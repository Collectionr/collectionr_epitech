import json
from collections.abc import Callable
from dataclasses import replace
from datetime import timedelta
from pathlib import Path
from typing import Any

import pytest
from redis.exceptions import ConnectionError as RedisConnectionError

from app.inference.engine import ModelUnavailableError
from app.jobs import consumer as consumer_module
from app.jobs.contract import MESSAGE_MAX_BYTES, PAYLOAD_FIELD
from app.jobs.models import Event, Job
from tests.conftest import (
    EVENTS_STREAM,
    JOB_LIFETIME,
    JOBS_STREAM,
    NOW,
    READING,
    Worker,
    build_job,
    build_worker,
    entries_of,
    logged,
)

Logs = pytest.LogCaptureFixture

REDIS_HOST = "redis-ocr"


def restarted(worker: Worker, **options: Any) -> Worker:
    """Another worker on the same Redis and volume: a restart, or a second worker."""
    return build_worker(worker.client, worker.root, **options)


def take_without_finishing(worker: Worker) -> None:
    """A worker that takes the next job and dies before acknowledging it."""
    worker.queue.ensure_group()
    assert worker.queue.claim(timeout=1) is not None


def fail_once[**P, T](function: Callable[P, T], *, on_call: int = 1) -> Callable[P, T]:
    """Wraps `function`: its call number `on_call` hits a Redis outage instead."""
    calls = 0

    def wrapper(*arguments: P.args, **keywords: P.kwargs) -> T:
        nonlocal calls
        calls += 1
        if calls == on_call:
            raise RedisConnectionError(f"Error 111 connecting to {REDIS_HOST}:6379")
        return function(*arguments, **keywords)

    return wrapper


@pytest.fixture
def no_retry_delay(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(consumer_module, "REDIS_RETRY_DELAY_SECONDS", 0)


# --- A job from start to end -------------------------------------------------


def test_a_job_goes_from_processing_to_done(worker: Worker) -> None:
    job = worker.submit()

    worker.consumer.run()

    assert worker.statuses_of(job) == ["processing", "done"]
    result = worker.volume.read_result(job.job_id)
    assert result is not None
    assert result.produced_at == NOW
    assert result.result.name == "Pikachu"
    assert result.result.set_number == "058/102"
    assert result.result.language == "en"
    assert result.result.confidence == 0.9
    assert result.result.model_version == "scripted-1"
    assert result.result.processing_ms >= 0
    # What the engine could not read stays empty: no guess.
    assert result.result.set_code is None
    assert result.result.rarity is None
    assert not worker.volume.has_image(job)
    assert worker.queue.unacknowledged_count() == 0


def test_a_job_that_is_over_leaves_the_jobs_stream(worker: Worker) -> None:
    worker.submit()
    worker.submit(b"fail")
    worker.push_raw(b"not json")

    worker.consumer.run()

    # Done, failed or unusable: nothing piles up in Redis.
    assert entries_of(worker.client, JOBS_STREAM) == []


def test_the_steps_of_a_job_follow_the_order_of_the_contract(
    worker: Worker, monkeypatch: pytest.MonkeyPatch
) -> None:
    job = worker.submit()
    seen: list[tuple[str, bool, bool, int]] = []
    publish = worker.events.publish

    def recording_publish(event: Event) -> None:
        seen.append(
            (
                event.status,
                worker.volume.read_result(job.job_id) is not None,
                worker.volume.has_image(job),
                worker.queue.unacknowledged_count(),
            )
        )
        publish(event)

    monkeypatch.setattr(worker.events, "publish", recording_publish)

    worker.consumer.run()

    # status, result written, image still there, job not acknowledged yet
    assert seen == [("processing", False, True, 1), ("done", True, True, 1)]


def test_jobs_are_processed_first_in_first_out(worker: Worker) -> None:
    jobs = [worker.submit() for _ in range(3)]

    worker.consumer.run()

    assert worker.engine.calls == [job.job_id for job in jobs]
    assert [event.job_id for event in worker.published() if event.status == "done"] == [
        job.job_id for job in jobs
    ]


def test_every_event_follows_the_contract(worker: Worker) -> None:
    worker.submit()
    worker.submit(b"no-card")

    worker.consumer.run()

    raw = entries_of(worker.client, EVENTS_STREAM)
    assert len(raw) == 4
    for fields in raw:
        assert list(fields) == [PAYLOAD_FIELD.encode()]
        event = json.loads(fields[PAYLOAD_FIELD.encode()])
        assert event["schema_version"] == 1
        assert event["attempt"] == 1
        assert event["emitted_at"] == "2026-11-15T10:00:00.000Z"
        # The error only on an error, and never the result of the reading.
        assert ("error" in event) == (event["status"] == "error")
        assert set(event) <= {
            "schema_version",
            "job_id",
            "attempt",
            "status",
            "emitted_at",
            "error",
        }


# --- Failures of the inference -------------------------------------------------


@pytest.mark.parametrize(
    ("image", "code", "image_kept"),
    [
        (b"fail", "INFERENCE_FAILED", True),
        (b"unreadable", "IMAGE_UNREADABLE", False),
        (b"no-card", "NO_CARD_DETECTED", False),
        (b"no-model", "MODEL_UNAVAILABLE", True),
        (b"crash", "INFERENCE_FAILED", True),
    ],
)
def test_a_failure_of_the_engine_is_reported_with_its_code(
    worker: Worker, image: bytes, code: str, image_kept: bool
) -> None:
    job = worker.submit(image)

    worker.consumer.run()

    assert worker.statuses_of(job) == ["processing", f"error:{code}"]
    assert worker.volume.read_result(job.job_id) is None
    # Kept only after a failure the backend may queue again (contract §6.2).
    assert worker.volume.has_image(job) is image_kept
    assert worker.queue.unacknowledged_count() == 0


def test_a_retry_reads_the_image_the_failed_attempt_left(worker: Worker) -> None:
    job = worker.submit(job=build_job(attempt=1))

    def out_of_memory(image: Path) -> None:
        raise ModelUnavailableError("CUDA out of memory on device 0")

    worker.engine.on_predict = out_of_memory
    worker.consumer.run()
    assert worker.statuses_of(job) == ["processing", "error:MODEL_UNAVAILABLE"]
    assert worker.volume.has_image(job)

    # What the backend does with a retryable failure: the same job, queued again
    # with the next attempt number, and no new image.
    again = restarted(worker)
    again.submit(content=None, job=build_job(job.job_id, attempt=2))
    again.consumer.run()

    assert worker.statuses_of(job) == [
        "processing",
        "error:MODEL_UNAVAILABLE",
        "processing",
        "done",
    ]
    assert again.engine.calls == [job.job_id]
    assert [event.attempt for event in again.published()] == [1, 1, 2, 2]
    # The job is over for good: the image goes.
    assert not again.volume.has_image(job)
    assert again.queue.unacknowledged_count() == 0


def test_a_replayed_attempt_is_told_apart_from_the_next_one(
    worker: Worker, monkeypatch: pytest.MonkeyPatch
) -> None:
    job = worker.submit(job=build_job(attempt=1))

    def out_of_memory(image: Path) -> None:
        raise ModelUnavailableError("CUDA out of memory on device 0")

    # The acknowledgement of attempt 1 is lost: its message stays pending, while the
    # backend, which got the error, queues attempt 2.
    monkeypatch.setattr(worker.queue, "ack", lambda delivery: None)
    worker.engine.on_predict = out_of_memory
    worker.consumer.run()

    again = restarted(worker)
    again.submit(content=None, job=build_job(job.job_id, attempt=2))
    again.engine.on_predict = out_of_memory
    again.consumer.run()

    # Three errors for two attempts: the number is what lets the backend ignore the
    # replay of the first one.
    errors = [e.attempt for e in again.published() if e.status == "error"]
    assert errors == [1, 1, 2]
    assert again.volume.has_image(job)


@pytest.mark.parametrize("image", [b"fail", b"crash", b"no-model"])
def test_what_the_engine_said_never_reaches_the_backend(
    worker: Worker, image: bytes
) -> None:
    worker.submit(image)

    worker.consumer.run()

    # The last event: the error.
    last = entries_of(worker.client, EVENTS_STREAM)[-1]
    payload = last[PAYLOAD_FIELD.encode()].decode()
    assert "CUDA" not in payload
    assert "/data/ocr" not in payload
    assert json.loads(payload)["error"]["message"] in {
        "Inference failed",
        "Model is not available",
    }


def test_a_failed_job_does_not_stop_the_worker(worker: Worker) -> None:
    failed = worker.submit(b"crash")
    following = worker.submit()

    worker.consumer.run()

    assert worker.statuses_of(failed) == ["processing", "error:INFERENCE_FAILED"]
    assert worker.statuses_of(following) == ["processing", "done"]


def test_an_unexpected_error_is_logged_with_its_stack(
    worker: Worker, caplog: Logs
) -> None:
    job = worker.submit(b"crash")

    worker.consumer.run()

    [entry] = logged(caplog, "Unexpected error during inference")
    assert entry["job_id"] == job.job_id
    assert entry["exc_info"] is not None


@pytest.mark.parametrize(
    "changes",
    [
        {"name": "x" * 101},
        {"name": "Pika\x00chu"},
        {"confidence": 1.5},
        {"confidence": float("nan")},
        {"language": "de"},
        {"set_number": 36},
    ],
)
def test_a_reading_the_contract_refuses_fails_that_job_only(
    worker: Worker, changes: dict[str, Any]
) -> None:
    worker.engine.reading = replace(READING, **changes)
    job = worker.submit()

    worker.consumer.run()

    assert worker.statuses_of(job) == ["processing", "error:INFERENCE_FAILED"]
    assert worker.volume.read_result(job.job_id) is None
    assert worker.queue.unacknowledged_count() == 0


@pytest.mark.parametrize(
    ("field", "read", "written"),
    [
        ("name", " Pikachu", "Pikachu"),
        ("name", "Pikachu \n", "Pikachu"),
        ("name", "Pikachu\nex", "Pikachu ex"),
        ("set_code", "TWM  FR", "TWM FR"),
        ("set_number", "\t036/167", "036/167"),
        ("rarity", "Rare\n", "Rare"),
        ("name", "", None),
        ("set_code", "   ", None),
        ("set_number", "\n", None),
        ("rarity", "", None),
    ],
)
def test_the_whitespace_around_a_text_read_off_the_card_does_not_fail_the_job(
    worker: Worker, field: str, read: str, written: str | None
) -> None:
    changes: dict[str, Any] = {field: read}
    worker.engine.reading = replace(READING, **changes)
    job = worker.submit()

    worker.consumer.run()

    # An empty reading is an unread field, not an error (contract §5.3).
    assert worker.statuses_of(job) == ["processing", "done"]
    result = worker.volume.read_result(job.job_id)
    assert result is not None
    assert getattr(result.result, field) == written
    # The rest of the card is kept as it was read.
    assert result.result.language == "en"
    assert result.result.confidence == 0.9


def test_a_missing_image_is_reported_without_calling_the_engine(
    worker: Worker,
) -> None:
    job = worker.submit(content=None)

    worker.consumer.run()

    assert worker.statuses_of(job) == ["processing", "error:IMAGE_NOT_FOUND"]
    assert worker.engine.calls == []


def test_a_volume_that_cannot_be_accessed_fails_the_job_not_the_worker(
    worker: Worker, monkeypatch: pytest.MonkeyPatch, caplog: Logs
) -> None:
    job = worker.submit()
    following = worker.submit()
    has_image = worker.volume.has_image

    def denied_for_the_first_job(checked: Job) -> bool:
        if checked.job_id == job.job_id:
            raise PermissionError("Access denied: /data/ocr/jobs")
        return has_image(checked)

    monkeypatch.setattr(worker.volume, "has_image", denied_for_the_first_job)

    worker.consumer.run()

    # The backend gets a final status, and the worker carries on with the next job.
    assert worker.statuses_of(job) == ["processing", "error:INFERENCE_FAILED"]
    assert worker.statuses_of(following) == ["processing", "done"]
    assert worker.engine.calls == [following.job_id]
    assert worker.queue.unacknowledged_count() == 0
    [entry] = logged(caplog, "Image could not be accessed")
    assert entry["job_id"] == job.job_id
    assert entry["exc_info"] is not None


def test_a_result_that_cannot_be_written_fails_the_job(
    worker: Worker, monkeypatch: pytest.MonkeyPatch, caplog: Logs
) -> None:
    def full_disk(result: object) -> None:
        raise OSError("No space left on device")

    monkeypatch.setattr(worker.volume, "write_result", full_disk)
    job = worker.submit()

    worker.consumer.run()

    assert worker.statuses_of(job) == ["processing", "error:INFERENCE_FAILED"]
    assert len(logged(caplog, "Result file could not be written")) == 1
    # A failure the backend may queue again: the image is kept for the retry.
    assert worker.volume.has_image(job)


def test_an_image_that_cannot_be_deleted_does_not_fail_the_job(
    worker: Worker, monkeypatch: pytest.MonkeyPatch, caplog: Logs
) -> None:
    def locked(job: Job) -> None:
        raise PermissionError("Access denied")

    monkeypatch.setattr(worker.volume, "delete_image", locked)
    job = worker.submit()

    worker.consumer.run()

    assert worker.statuses_of(job) == ["processing", "done"]
    assert len(logged(caplog, "Image could not be deleted")) == 1
    assert worker.queue.unacknowledged_count() == 0


# --- Deadline ------------------------------------------------------------------


def test_an_expired_job_is_not_processed(worker: Worker, caplog: Logs) -> None:
    # The worker takes the job at the very moment its deadline is reached.
    late = restarted(worker, clock=lambda: NOW + JOB_LIFETIME)
    job = late.submit()

    late.consumer.run()

    # No `processing`: the job is refused before anything starts.
    assert late.statuses_of(job) == ["error:JOB_EXPIRED"]
    assert late.engine.calls == []
    assert not late.volume.has_image(job)
    assert late.queue.unacknowledged_count() == 0
    assert logged(caplog, "Expired job not processed")[0]["job_id"] == job.job_id


def test_a_job_is_processed_until_the_last_moment(worker: Worker) -> None:
    on_time = restarted(
        worker, clock=lambda: NOW + JOB_LIFETIME - timedelta(milliseconds=1)
    )
    job = on_time.submit()

    on_time.consumer.run()

    assert on_time.statuses_of(job) == ["processing", "done"]


# --- Messages off contract -----------------------------------------------------


def test_an_invalid_job_whose_attempt_is_unreadable_is_answered_without_it(
    worker: Worker,
) -> None:
    job = build_job()
    message = json.loads(job.model_dump_json()) | {"attempt": "first"}
    worker.push_raw(json.dumps(message))

    worker.consumer.run()

    [fields] = entries_of(worker.client, EVENTS_STREAM)
    event = json.loads(fields[PAYLOAD_FIELD.encode()])
    assert event["error"]["code"] == "INVALID_JOB"
    assert "attempt" not in event


def test_an_invalid_job_with_a_usable_id_is_answered(
    worker: Worker, caplog: Logs
) -> None:
    job = build_job()
    message = json.loads(job.model_dump_json()) | {"user_id": "user-42"}
    worker.push_raw(json.dumps(message))

    worker.consumer.run()

    assert worker.statuses_of(job) == ["error:INVALID_JOB"]
    assert [event.attempt for event in worker.published()] == [job.attempt]
    assert worker.engine.calls == []
    assert worker.queue.unacknowledged_count() == 0
    [entry] = logged(caplog, "Invalid job message rejected")
    assert entry["job_id"] == job.job_id
    assert entry["fields"] == ["user_id"]
    # Names of the faulty fields only: never what the message held.
    assert "user-42" not in caplog.text


@pytest.mark.parametrize(
    ("changes", "fields"),
    [
        ({"schema_version": 2}, ["schema_version"]),
        ({"image_path": "jobs/../../secret/input.jpg"}, ["image_path"]),
        ({"expires_at": "2026-11-15T09:00:00.000Z"}, ["expires_at"]),
        (
            {"attempt": 0, "image_mime_type": "image/gif"},
            ["attempt", "image_mime_type"],
        ),
    ],
)
def test_the_faulty_fields_of_an_invalid_job_are_logged_by_name(
    worker: Worker, caplog: Logs, changes: dict[str, Any], fields: list[str]
) -> None:
    job = build_job()
    worker.push_raw(json.dumps(json.loads(job.model_dump_json()) | changes))

    worker.consumer.run()

    assert worker.statuses_of(job) == ["error:INVALID_JOB"]
    assert logged(caplog, "Invalid job message rejected")[0]["fields"] == fields
    assert "secret" not in caplog.text


@pytest.mark.parametrize(
    ("payload", "log"),
    [
        (b"not json", "Invalid job message dropped"),
        (b"[]", "Invalid job message dropped"),
        (
            b'{"job_id": "not-a-uuid", "schema_version": 1}',
            "Invalid job message dropped",
        ),
        (b"\xff\xfe", "Unreadable job message dropped"),
        (b"x" * (MESSAGE_MAX_BYTES + 1), "Oversized job message dropped"),
        # Nested too deep for the JSON parser: a poisoned message must not come
        # back forever (contract §7).
        pytest.param(b"[" * 16_000, "Invalid job message dropped", id="nested arrays"),
        pytest.param(
            b'{"job_id": ' + b"[" * 16_000,
            "Invalid job message dropped",
            id="nested arrays as job id",
        ),
    ],
)
def test_a_message_nobody_can_be_answered_for_is_dropped(
    worker: Worker, caplog: Logs, payload: bytes, log: str
) -> None:
    worker.push_raw(payload)
    following = worker.submit()

    worker.consumer.run()

    assert len(logged(caplog, log)) == 1
    # Dropped for good, and the worker carries on with the next job.
    assert worker.statuses_of(following) == ["processing", "done"]
    assert len(worker.published()) == 2
    assert worker.queue.unacknowledged_count() == 0


def test_an_entry_without_payload_is_dropped(worker: Worker, caplog: Logs) -> None:
    worker.client.xadd(JOBS_STREAM, {"other": "field"})

    worker.consumer.run()

    assert len(logged(caplog, "Job entry without payload dropped")) == 1
    assert worker.published() == []
    assert worker.queue.unacknowledged_count() == 0


def test_a_field_name_coming_from_a_message_is_made_harmless_in_the_logs(
    worker: Worker, caplog: Logs
) -> None:
    hostile = {f"field\n{number} injected": 1 for number in range(30)}
    worker.push_raw(json.dumps(hostile))

    worker.consumer.run()

    [entry] = logged(caplog, "Invalid job message dropped")
    fields = entry["fields"]
    assert isinstance(fields, list)
    assert len(fields) == 10
    assert all("\n" not in name and " " not in name for name in fields)


# --- A job delivered more than once ----------------------------------------------


def test_a_job_delivered_again_is_answered_without_running_the_inference_twice(
    worker: Worker, caplog: Logs
) -> None:
    job = worker.submit()
    worker.consumer.run()

    # The same job comes back, e.g. queued again by a backend that missed `done`.
    again = restarted(worker)
    again.submit(job=job)
    again.consumer.run()

    assert worker.statuses_of(job) == ["processing", "done", "done"]
    assert again.engine.calls == []
    assert not again.volume.has_image(job)
    assert again.queue.unacknowledged_count() == 0
    assert logged(caplog, "Job already has a result, not run again")[0]["job_id"] == (
        job.job_id
    )


def test_a_result_already_written_is_announced_even_after_the_deadline(
    worker: Worker,
) -> None:
    job = worker.submit()
    worker.consumer.run()

    late = restarted(worker, clock=lambda: NOW + timedelta(hours=1))
    late.submit(job=job)
    late.consumer.run()

    assert worker.statuses_of(job) == ["processing", "done", "done"]


def test_a_result_file_that_cannot_be_trusted_does_not_count_as_a_result(
    worker: Worker,
) -> None:
    job = worker.submit()
    (worker.root / "jobs" / job.job_id / "result.json").write_text("{", "utf-8")

    worker.consumer.run()

    assert worker.statuses_of(job) == ["processing", "done"]
    assert worker.engine.calls == [job.job_id]
    assert worker.volume.read_result(job.job_id) is not None


# --- A worker that stopped in the middle of a job --------------------------------


def test_a_worker_takes_back_the_job_it_left_unfinished(
    worker: Worker, caplog: Logs
) -> None:
    job = worker.submit()
    following = worker.submit()
    take_without_finishing(worker)

    again = restarted(worker)
    again.consumer.run()

    # The unfinished job first: it was queued before the other one.
    assert again.engine.calls == [job.job_id, following.job_id]
    assert worker.statuses_of(job) == ["processing", "done"]
    assert again.queue.unacknowledged_count() == 0
    assert logged(caplog, "Unfinished jobs taken back")[0]["jobs"] == 1


def test_the_job_of_a_dead_worker_is_taken_over_by_another_one(
    worker: Worker, caplog: Logs
) -> None:
    job = worker.submit()
    take_without_finishing(worker)

    other = restarted(worker, consumer="worker-2", claim_min_idle=0)
    other.consumer.run()

    assert worker.statuses_of(job) == ["processing", "done"]
    assert other.queue.unacknowledged_count() == 0
    assert logged(caplog, "Jobs of a stopped worker taken over")[0]["jobs"] == 1


def test_the_job_another_worker_is_running_is_left_to_it(worker: Worker) -> None:
    worker.submit()
    take_without_finishing(worker)

    # Default settings of the tests: a job is abandoned after an hour only.
    other = restarted(worker, consumer="worker-2")
    other.consumer.run()

    assert other.engine.calls == []
    assert other.queue.unacknowledged_count() == 1


# --- Shutdown --------------------------------------------------------------------


def test_a_stop_requested_before_the_loop_leaves_the_jobs_in_the_queue(
    worker: Worker,
) -> None:
    worker.submit()

    worker.consumer.stop()
    worker.consumer.run()

    assert worker.engine.calls == []
    assert worker.published() == []


def test_a_stop_requested_during_a_job_lets_it_finish(worker: Worker) -> None:
    job = worker.submit()
    following = worker.submit()
    worker.engine.on_predict = lambda image: worker.consumer.stop()

    worker.consumer.run()

    assert worker.statuses_of(job) == ["processing", "done"]
    assert worker.queue.unacknowledged_count() == 0
    # The next job was not taken: it waits for the next worker.
    assert worker.statuses_of(following) == []
    assert restarted(worker).queue.claim(timeout=1) is not None


def test_a_stop_requested_while_taking_jobs_back_leaves_the_others_for_later(
    worker: Worker,
) -> None:
    job = worker.submit()
    following = worker.submit()
    take_without_finishing(worker)
    take_without_finishing(worker)

    again = restarted(worker)
    again.engine.on_predict = lambda image: again.consumer.stop()
    again.consumer.run()

    assert worker.statuses_of(job) == ["processing", "done"]
    assert worker.statuses_of(following) == []
    assert again.queue.unacknowledged_count() == 1


# --- Redis outage ----------------------------------------------------------------


def test_a_redis_outage_is_waited_out(
    worker: Worker, monkeypatch: pytest.MonkeyPatch, caplog: Logs, no_retry_delay: None
) -> None:
    job = worker.submit()
    monkeypatch.setattr(worker.queue, "claim", fail_once(worker.queue.claim))

    worker.consumer.run()

    assert worker.statuses_of(job) == ["processing", "done"]
    [entry] = logged(caplog, "Redis unavailable, retrying")
    assert entry["error_type"] == "ConnectionError"
    # The message of a Redis error may hold the address of the instance.
    assert REDIS_HOST not in caplog.text


def test_a_job_interrupted_by_a_redis_outage_is_taken_back(
    worker: Worker, monkeypatch: pytest.MonkeyPatch, no_retry_delay: None
) -> None:
    job = worker.submit()
    # Redis goes away when the worker announces the job.
    monkeypatch.setattr(worker.events, "publish", fail_once(worker.events.publish))

    worker.consumer.run()

    assert worker.statuses_of(job) == ["processing", "done"]
    assert worker.engine.calls == [job.job_id]
    assert worker.queue.unacknowledged_count() == 0


def test_a_result_written_before_a_redis_outage_is_not_computed_again(
    worker: Worker, monkeypatch: pytest.MonkeyPatch, no_retry_delay: None
) -> None:
    job = worker.submit()
    # Redis goes away once the result is on the volume, before `done` is published.
    monkeypatch.setattr(
        worker.events, "publish", fail_once(worker.events.publish, on_call=2)
    )

    worker.consumer.run()

    assert worker.statuses_of(job) == ["processing", "done"]
    assert worker.engine.calls == [job.job_id]
    assert not worker.volume.has_image(job)
    assert worker.queue.unacknowledged_count() == 0


def test_a_group_lost_with_the_data_of_redis_is_created_again(
    worker: Worker, monkeypatch: pytest.MonkeyPatch, no_retry_delay: None
) -> None:
    claim = worker.queue.claim
    wiped: list[bool] = []

    def claim_after_a_wipe(timeout: int) -> object:
        if not wiped:
            # Redis restarted empty: the stream and its group are gone.
            wiped.append(True)
            worker.client.flushall()
        return claim(timeout)

    monkeypatch.setattr(worker.queue, "claim", claim_after_a_wipe)

    worker.consumer.run()
    job = restarted(worker).submit()
    restarted(worker).consumer.run()

    assert worker.statuses_of(job) == ["processing", "done"]


# --- Logs ------------------------------------------------------------------------


def test_the_life_of_a_job_is_logged(worker: Worker, info_logs: Logs) -> None:
    job = worker.submit(job=build_job(attempt=2))

    worker.consumer.run()

    [started] = logged(info_logs, "Job started")
    assert (started["job_id"], started["attempt"]) == (job.job_id, 2)
    [finished] = logged(info_logs, "Job finished")
    assert finished["job_id"] == job.job_id
    assert finished["status"] == "done"
    assert finished["error_code"] is None
    assert isinstance(finished["duration_ms"], int)
    assert logged(info_logs, "Worker started")[0]["engine"] == "scripted"
    assert len(logged(info_logs, "Worker stopped")) == 1


def test_a_failed_job_is_logged_with_its_error_code(
    worker: Worker, info_logs: Logs
) -> None:
    worker.submit(b"no-card")

    worker.consumer.run()

    [finished] = logged(info_logs, "Job finished")
    assert finished["status"] == "error"
    assert finished["error_code"] == "NO_CARD_DETECTED"


def test_the_logs_never_hold_what_was_read_off_the_card(
    worker: Worker, info_logs: Logs
) -> None:
    worker.submit()

    worker.consumer.run()

    assert READING.name is not None
    assert READING.name not in info_logs.text
