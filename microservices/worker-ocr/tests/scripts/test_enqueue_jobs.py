import json
import logging
import time
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from redis import Redis
from redis.exceptions import ConnectionError as RedisConnectionError

from app.core.json_logging import configure_logging
from app.inference.stub_engine import StubEngine
from app.jobs import consumer as consumer_module
from app.jobs.contract import PAYLOAD_FIELD, SCHEMA_VERSION
from app.jobs.models import ErrorCode, Event, EventStatus, Job
from app.jobs.queue import JobQueue
from app.jobs.volume import SharedVolume
from scripts import enqueue_jobs
from tests.conftest import (
    EVENTS_STREAM,
    JOBS_STREAM,
    NOW,
    build_consumer,
    build_settings,
    logged,
)

Logs = pytest.LogCaptureFixture


def job_folders(root: Path) -> list[Path]:
    jobs = root / "jobs"
    return sorted(jobs.iterdir()) if jobs.is_dir() else []


def checks_of(logs: Logs) -> dict[str, object]:
    """The entry that closes a run: its level and the three checks it carries."""
    [entry] = logged(logs, "Jobs checked")
    return {
        "level": entry["levelname"],
        "outcomes": entry["outcomes_as_expected"],
        "fifo": entry["fifo_order"],
        "images": entry["images_as_expected"],
    }


@pytest.fixture
def script(
    monkeypatch: pytest.MonkeyPatch, redis_client: Redis, tmp_path: Path
) -> Redis:
    """The script wired to the in-memory Redis, with a worker run at each poll."""
    monkeypatch.setattr(
        enqueue_jobs, "get_settings", lambda: build_settings(ocr_shared_dir=tmp_path)
    )
    monkeypatch.setattr(enqueue_jobs, "create_redis_client", lambda _: redis_client)
    # The tests read the log entries themselves: the JSON handler would take the
    # place of the one that captures them.
    monkeypatch.setattr(enqueue_jobs, "configure_logging", lambda level: None)

    def run_worker(_seconds: float) -> None:
        # The fake engine, as in a real manual test: the script writes its markers.
        consumer, _, _, _ = build_consumer(
            redis_client, tmp_path, StubEngine(), clock=lambda: datetime.now(UTC)
        )
        consumer.run()

    monkeypatch.setattr(time, "sleep", run_worker)
    return redis_client


@pytest.fixture
def root_logging() -> Iterator[None]:
    """Puts back the handlers of the root logger once the script has set its own."""
    root = logging.getLogger()
    saved_handlers, saved_level = root.handlers[:], root.level
    yield
    root.handlers[:] = saved_handlers
    root.setLevel(saved_level)


def test_build_jobs_builds_jobs_of_the_contract() -> None:
    jobs = enqueue_jobs.build_jobs(count=3, timeout=30)

    assert len({job.job_id for job in jobs}) == 3
    for job in jobs:
        assert job.image_path == f"jobs/{job.job_id}/input.jpg"
        assert job.image_mime_type == "image/jpeg"
        assert job.attempt == 1
        assert job.expires_at - job.submitted_at == timedelta(seconds=30)
        # What is sent is a message the worker accepts.
        assert Job.model_validate_json(job.model_dump_json()).job_id == job.job_id


@pytest.mark.parametrize(
    "argv",
    [
        ["--count", "0"],
        ["--failures", "-1"],
        ["--count", "2", "--failures", "3"],
        ["--timeout", "0"],
        ["--timeout", "-5"],
    ],
)
def test_inconsistent_arguments_are_rejected(argv: list[str]) -> None:
    with pytest.raises(SystemExit):
        enqueue_jobs.parse_arguments(argv)


def test_jobs_are_pushed_followed_and_reported(
    script: Redis, info_logs: Logs, tmp_path: Path
) -> None:
    exit_code = enqueue_jobs.main(["--count", "3", "--failures", "1"])

    assert exit_code == enqueue_jobs.EXIT_OK
    assert [entry["number"] for entry in logged(info_logs, "Job queued")] == [1, 2, 3]
    statuses = [entry["status"] for entry in logged(info_logs, "Job status received")]
    assert statuses.count(EventStatus.PROCESSING) == 3
    assert [
        (entry["status"], entry["error_code"], entry["levelname"])
        for entry in logged(info_logs, "Job outcome")
    ] == [
        (EventStatus.ERROR, ErrorCode.INFERENCE_FAILED, "INFO"),
        (EventStatus.DONE, None, "INFO"),
        (EventStatus.DONE, None, "INFO"),
    ]
    assert checks_of(info_logs) == {
        "level": "INFO",
        "outcomes": True,
        "fifo": True,
        "images": True,
    }
    # Like the backend once a result is read: nothing is left in the volume.
    assert job_folders(tmp_path) == []


def test_the_script_logs_json_lines_on_stdout(
    script: Redis,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    root_logging: None,
) -> None:
    monkeypatch.setattr(enqueue_jobs, "configure_logging", configure_logging)

    exit_code = enqueue_jobs.main(["--count", "1"])

    captured = capsys.readouterr()
    # The worker of the fixture runs in the same process: its lines are there too.
    lines = [
        line
        for line in map(json.loads, captured.out.splitlines())
        if line["logger"] == "scripts.enqueue_jobs"
    ]
    assert exit_code == enqueue_jobs.EXIT_OK
    assert [(line["level"], line["msg"]) for line in lines] == [
        ("info", "Job queued"),
        ("info", "Job status received"),
        ("info", "Job status received"),
        ("info", "Job outcome"),
        ("info", "Jobs checked"),
    ]
    assert lines[-1]["images_as_expected"] is True
    assert captured.err == ""


def test_only_the_events_of_the_pushed_jobs_are_followed(
    script: Redis, info_logs: Logs
) -> None:
    # Left in the stream by an earlier run.
    earlier = Event(
        schema_version=SCHEMA_VERSION,
        job_id="00000000-0000-4000-8000-000000000000",
        attempt=1,
        status=EventStatus.DONE,
        emitted_at=datetime.now(UTC),
    )
    script.xadd(EVENTS_STREAM, {PAYLOAD_FIELD: earlier.to_json()})

    exit_code = enqueue_jobs.main(["--count", "1"])

    followed = logged(info_logs, "Job status received")
    assert exit_code == enqueue_jobs.EXIT_OK
    assert len(followed) == 2
    assert earlier.job_id not in [entry["job_id"] for entry in followed]


def test_no_wait_only_pushes_the_jobs(
    script: Redis, info_logs: Logs, tmp_path: Path
) -> None:
    exit_code = enqueue_jobs.main(["--count", "2", "--no-wait"])

    assert exit_code == enqueue_jobs.EXIT_OK
    assert script.xlen(JOBS_STREAM) == 2
    # The images stay: a worker will need them.
    assert [
        [file.name for file in folder.iterdir()] for folder in job_folders(tmp_path)
    ] == [["input.jpg"], ["input.jpg"]]
    assert len(logged(info_logs, "Job queued")) == 2
    assert logged(info_logs, "Jobs checked") == []


def test_jobs_never_processed_are_reported_as_a_failure(
    script: Redis, monkeypatch: pytest.MonkeyPatch, info_logs: Logs, tmp_path: Path
) -> None:
    # No worker is running.
    monkeypatch.setattr(time, "sleep", lambda _seconds: None)

    exit_code = enqueue_jobs.main(["--count", "1", "--timeout", "0.05"])

    [outcome] = logged(info_logs, "Job outcome")
    assert exit_code == enqueue_jobs.EXIT_UNEXPECTED_OUTCOME
    assert outcome["status"] is None
    assert outcome["levelname"] == "ERROR"
    # The image nobody read is still there, and no job was started.
    assert checks_of(info_logs) == {
        "level": "ERROR",
        "outcomes": False,
        "fifo": False,
        "images": False,
    }
    assert job_folders(tmp_path) == []


def test_a_worker_that_keeps_the_images_is_reported(
    script: Redis, monkeypatch: pytest.MonkeyPatch, info_logs: Logs
) -> None:
    monkeypatch.setattr(SharedVolume, "delete_image", lambda self, job: None)

    exit_code = enqueue_jobs.main(["--count", "1"])

    [outcome] = logged(info_logs, "Job outcome")
    assert exit_code == enqueue_jobs.EXIT_UNEXPECTED_OUTCOME
    assert outcome["levelname"] == "ERROR"
    assert (outcome["outcome_as_expected"], outcome["image_as_expected"]) == (
        True,
        False,
    )
    assert checks_of(info_logs) == {
        "level": "ERROR",
        "outcomes": True,
        "fifo": True,
        "images": False,
    }


def test_a_worker_that_deletes_an_image_needed_for_a_retry_is_reported(
    script: Redis, monkeypatch: pytest.MonkeyPatch, info_logs: Logs
) -> None:
    # A worker that deletes the image whatever the failure.
    monkeypatch.setattr(consumer_module, "RETRYABLE_ERROR_CODES", frozenset())

    exit_code = enqueue_jobs.main(["--count", "1", "--failures", "1"])

    assert exit_code == enqueue_jobs.EXIT_UNEXPECTED_OUTCOME
    assert checks_of(info_logs) == {
        "level": "ERROR",
        "outcomes": True,
        "fifo": True,
        "images": False,
    }


def test_an_event_off_contract_is_ignored(script: Redis, caplog: Logs) -> None:
    valid = Event(
        schema_version=SCHEMA_VERSION,
        job_id="00000000-0000-4000-8000-000000000000",
        attempt=1,
        status=EventStatus.PROCESSING,
        emitted_at=NOW,
    )
    script.xadd(EVENTS_STREAM, {PAYLOAD_FIELD: "not an event"})
    script.xadd(EVENTS_STREAM, {"other": "field"})
    last = script.xadd(EVENTS_STREAM, {PAYLOAD_FIELD: valid.to_json()})

    events, after = enqueue_jobs.read_events(script, EVENTS_STREAM, "0-0")

    assert events == [valid]
    assert after.encode() == last
    assert [
        entry["levelname"] for entry in logged(caplog, "Invalid event ignored")
    ] == ["WARNING", "WARNING"]


def test_an_unreachable_redis_is_reported_without_its_address(
    script: Redis, monkeypatch: pytest.MonkeyPatch, caplog: Logs, tmp_path: Path
) -> None:
    def unreachable(*_: object) -> None:
        raise RedisConnectionError("Error 111 connecting to redis-ocr:6379")

    monkeypatch.setattr(JobQueue, "enqueue", unreachable)

    exit_code = enqueue_jobs.main(["--count", "1"])

    [entry] = logged(caplog, "Redis unreachable")
    assert exit_code == enqueue_jobs.EXIT_REDIS_UNREACHABLE
    assert entry["levelname"] == "ERROR"
    assert entry["error_type"] == "ConnectionError"
    # Neither in a field nor through the exception itself.
    assert entry["exc_info"] is None
    assert "redis-ocr" not in str(entry)
    # The image written before Redis failed is not left behind.
    assert job_folders(tmp_path) == []
