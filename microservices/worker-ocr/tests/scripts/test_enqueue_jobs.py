import time
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from redis import Redis
from redis.exceptions import ConnectionError as RedisConnectionError

from app.inference.stub_engine import StubEngine
from app.jobs import consumer as consumer_module
from app.jobs.contract import PAYLOAD_FIELD, SCHEMA_VERSION
from app.jobs.models import Event, EventStatus, Job
from app.jobs.queue import JobQueue
from app.jobs.volume import SharedVolume
from scripts import enqueue_jobs
from tests.conftest import (
    EVENTS_STREAM,
    JOBS_STREAM,
    NOW,
    build_consumer,
    build_settings,
)

Output = pytest.CaptureFixture[str]


def job_folders(root: Path) -> list[Path]:
    jobs = root / "jobs"
    return sorted(jobs.iterdir()) if jobs.is_dir() else []


@pytest.fixture
def script(
    monkeypatch: pytest.MonkeyPatch, redis_client: Redis, tmp_path: Path
) -> Redis:
    """The script wired to the in-memory Redis, with a worker run at each poll."""
    monkeypatch.setattr(
        enqueue_jobs, "get_settings", lambda: build_settings(ocr_shared_dir=tmp_path)
    )
    monkeypatch.setattr(enqueue_jobs, "create_redis_client", lambda _: redis_client)

    def run_worker(_seconds: float) -> None:
        # The fake engine, as in a real manual test: the script writes its markers.
        consumer, _, _, _ = build_consumer(
            redis_client, tmp_path, StubEngine(), clock=lambda: datetime.now(UTC)
        )
        consumer.run()

    monkeypatch.setattr(time, "sleep", run_worker)
    return redis_client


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
    script: Redis, capsys: Output, tmp_path: Path
) -> None:
    exit_code = enqueue_jobs.main(["--count", "3", "--failures", "1"])

    output = capsys.readouterr().out
    assert exit_code == enqueue_jobs.EXIT_OK
    assert output.count("queued") == 3
    assert output.count("processing") == 3
    assert output.count("INFERENCE_FAILED") == 1
    assert "expected outcome for every job: yes" in output
    assert "processed in FIFO order:        yes" in output
    assert "images kept only for a retry:   yes" in output
    # Like the backend once a result is read: nothing is left in the volume.
    assert job_folders(tmp_path) == []


def test_only_the_events_of_the_pushed_jobs_are_followed(
    script: Redis, capsys: Output
) -> None:
    # Left in the stream by an earlier run.
    earlier = Event(
        schema_version=SCHEMA_VERSION,
        job_id="00000000-0000-4000-8000-000000000000",
        status=EventStatus.DONE,
        emitted_at=datetime.now(UTC),
    )
    script.xadd(EVENTS_STREAM, {PAYLOAD_FIELD: earlier.to_json()})

    exit_code = enqueue_jobs.main(["--count", "1"])

    output = capsys.readouterr().out
    assert exit_code == enqueue_jobs.EXIT_OK
    assert earlier.job_id not in output


def test_no_wait_only_pushes_the_jobs(
    script: Redis, capsys: Output, tmp_path: Path
) -> None:
    exit_code = enqueue_jobs.main(["--count", "2", "--no-wait"])

    assert exit_code == enqueue_jobs.EXIT_OK
    assert script.xlen(JOBS_STREAM) == 2
    # The images stay: a worker will need them.
    assert [
        [file.name for file in folder.iterdir()] for folder in job_folders(tmp_path)
    ] == [["input.jpg"], ["input.jpg"]]
    assert "expected outcome" not in capsys.readouterr().out


def test_jobs_never_processed_are_reported_as_a_failure(
    script: Redis, monkeypatch: pytest.MonkeyPatch, capsys: Output, tmp_path: Path
) -> None:
    # No worker is running.
    monkeypatch.setattr(time, "sleep", lambda _seconds: None)

    exit_code = enqueue_jobs.main(["--count", "1", "--timeout", "0.05"])

    output = capsys.readouterr().out
    assert exit_code == enqueue_jobs.EXIT_UNEXPECTED_OUTCOME
    assert "no answer" in output
    assert "expected outcome for every job: NO" in output
    assert "processed in FIFO order:        NO" in output
    assert job_folders(tmp_path) == []


def test_a_worker_that_keeps_the_images_is_reported(
    script: Redis, monkeypatch: pytest.MonkeyPatch, capsys: Output
) -> None:
    monkeypatch.setattr(SharedVolume, "delete_image", lambda self, job: None)

    exit_code = enqueue_jobs.main(["--count", "1"])

    output = capsys.readouterr().out
    assert exit_code == enqueue_jobs.EXIT_UNEXPECTED_OUTCOME
    assert "expected outcome for every job: yes" in output
    assert "images kept only for a retry:   NO" in output


def test_a_worker_that_deletes_an_image_needed_for_a_retry_is_reported(
    script: Redis, monkeypatch: pytest.MonkeyPatch, capsys: Output
) -> None:
    # A worker that deletes the image whatever the failure.
    monkeypatch.setattr(consumer_module, "RETRYABLE_ERROR_CODES", frozenset())

    exit_code = enqueue_jobs.main(["--count", "1", "--failures", "1"])

    output = capsys.readouterr().out
    assert exit_code == enqueue_jobs.EXIT_UNEXPECTED_OUTCOME
    assert "expected outcome for every job: yes" in output
    assert "images kept only for a retry:   NO" in output


def test_an_event_off_contract_is_ignored(script: Redis, capsys: Output) -> None:
    valid = Event(
        schema_version=SCHEMA_VERSION,
        job_id="00000000-0000-4000-8000-000000000000",
        status=EventStatus.PROCESSING,
        emitted_at=NOW,
    )
    script.xadd(EVENTS_STREAM, {PAYLOAD_FIELD: "not an event"})
    script.xadd(EVENTS_STREAM, {"other": "field"})
    last = script.xadd(EVENTS_STREAM, {PAYLOAD_FIELD: valid.to_json()})

    events, after = enqueue_jobs.read_events(script, EVENTS_STREAM, "0-0")

    assert events == [valid]
    assert after.encode() == last
    assert capsys.readouterr().err.count("invalid event ignored") == 2


def test_an_unreachable_redis_is_reported_without_its_address(
    script: Redis, monkeypatch: pytest.MonkeyPatch, capsys: Output, tmp_path: Path
) -> None:
    def unreachable(*_: object) -> None:
        raise RedisConnectionError("Error 111 connecting to redis-ocr:6379")

    monkeypatch.setattr(JobQueue, "enqueue", unreachable)

    exit_code = enqueue_jobs.main(["--count", "1"])

    captured = capsys.readouterr()
    assert exit_code == enqueue_jobs.EXIT_REDIS_UNREACHABLE
    assert "Redis unreachable (ConnectionError)" in captured.err
    assert "redis-ocr" not in captured.err
    # The image written before Redis failed is not left behind.
    assert job_folders(tmp_path) == []
