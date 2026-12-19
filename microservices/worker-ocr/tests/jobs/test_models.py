import json
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from pydantic import ValidationError

from app.jobs.contract import (
    CARD_NAME_MAX_LENGTH,
    ERROR_MESSAGE_MAX_LENGTH,
    MESSAGE_MAX_BYTES,
    PROCESSING_MS_MAX,
    SCHEMA_VERSION,
)
from app.jobs.models import (
    RETRYABLE_ERROR_CODES,
    CardResult,
    ErrorCode,
    Event,
    EventError,
    EventStatus,
    Job,
    ResultFile,
    extract_attempt,
    extract_job_id,
)
from tests.conftest import CONTRACT_EXAMPLES, NOW, build_job

JOB_ID = "a3f8c1d2-4e56-7890-abcd-ef1234567890"
OTHER_JOB_ID = "00000000-0000-4000-8000-000000000000"


def example(name: str) -> str:
    """One of the JSON examples published with the contract."""
    return (CONTRACT_EXAMPLES / name).read_text(encoding="utf-8")


def example_fields(name: str) -> dict[str, Any]:
    fields: dict[str, Any] = json.loads(example(name))
    return fields


def broken_fields(error: ValidationError) -> set[str]:
    """Names of the fields a document was refused for."""
    return {
        str(detail["loc"][0]) if detail["loc"] else detail["type"]
        for detail in error.errors()
    }


def test_the_job_of_the_contract_is_read() -> None:
    job = Job.model_validate_json(example("job.json"))

    assert job.job_id == JOB_ID
    assert job.image_path == f"jobs/{JOB_ID}/input.jpg"
    assert job.image_mime_type == "image/jpeg"
    assert job.attempt == 1
    assert job.submitted_at == datetime(2026, 11, 15, 10, 0, 0, tzinfo=UTC)
    assert job.expires_at == datetime(2026, 11, 15, 10, 1, 0, tzinfo=UTC)


@pytest.mark.parametrize(
    ("model", "name"),
    [
        (Job, "job.json"),
        (Event, "event-processing.json"),
        (Event, "event-done.json"),
        (Event, "event-error.json"),
        (Event, "event-error-invalid-job.json"),
        (ResultFile, "result-file.json"),
        (ResultFile, "result-file-partial.json"),
    ],
)
def test_a_document_is_written_exactly_as_the_contract_shows_it(
    model: type[Job] | type[Event] | type[ResultFile], name: str
) -> None:
    document = model.model_validate_json(example(name))

    written = (
        document.model_dump_json() if isinstance(document, Job) else document.to_json()
    )

    # Same fields, same values, same timestamp format: nothing added, nothing lost.
    assert json.loads(written) == example_fields(name)


@pytest.mark.parametrize(
    ("changes", "field"),
    [
        ({"schema_version": 2}, "schema_version"),
        ({"schema_version": "1"}, "schema_version"),
        ({"schema_version": True}, "schema_version"),
        ({"schema_version": 1.0}, "schema_version"),
        ({"user_id": "42"}, "user_id"),
        ({"job_id": JOB_ID.upper()}, "job_id"),
        ({"job_id": "not-a-uuid"}, "job_id"),
        ({"job_id": 42}, "job_id"),
        ({"image_path": "jobs/../../etc/passwd"}, "image_path"),
        ({"image_path": f"/data/ocr/jobs/{JOB_ID}/input.jpg"}, "image_path"),
        ({"image_path": f"jobs/{OTHER_JOB_ID}/input.jpg"}, "image_path"),
        ({"image_path": f"jobs/{JOB_ID}/input.png"}, "image_path"),
        ({"image_path": f"jobs/{JOB_ID}/card.jpg"}, "image_path"),
        ({"image_mime_type": "image/gif"}, "image_mime_type"),
        ({"attempt": 0}, "attempt"),
        ({"attempt": "1"}, "attempt"),
        ({"submitted_at": "2026-11-15T10:00:00"}, "submitted_at"),
        ({"submitted_at": "yesterday"}, "submitted_at"),
        ({"expires_at": "2026-11-15T10:00:00.000Z"}, "expires_at"),
        ({"expires_at": "2026-11-15T09:59:59.000Z"}, "expires_at"),
        ({"expires_at": None}, "expires_at"),
    ],
)
def test_a_job_off_contract_is_refused(changes: dict[str, Any], field: str) -> None:
    message = json.dumps(example_fields("job.json") | changes)

    with pytest.raises(ValidationError) as error:
        Job.model_validate_json(message)

    assert broken_fields(error.value) == {field}


@pytest.mark.parametrize("field", sorted(Job.model_fields))
def test_every_field_of_a_job_is_mandatory(field: str) -> None:
    fields = example_fields("job.json")
    del fields[field]

    with pytest.raises(ValidationError) as error:
        Job.model_validate_json(json.dumps(fields))

    assert broken_fields(error.value) == {field}


@pytest.mark.parametrize("message", ["", "not json", "[]", "null", '"job"'])
def test_a_message_that_is_not_a_json_object_is_refused(message: str) -> None:
    with pytest.raises(ValidationError):
        Job.model_validate_json(message)


@pytest.mark.parametrize(
    ("mime_type", "extension"),
    [("image/jpeg", "jpg"), ("image/png", "png"), ("image/webp", "webp")],
)
def test_the_image_path_follows_the_image_format(
    mime_type: str, extension: str
) -> None:
    fields = example_fields("job.json") | {
        "image_mime_type": mime_type,
        "image_path": f"jobs/{JOB_ID}/input.{extension}",
    }

    job = Job.model_validate_json(json.dumps(fields))

    assert job.image_path.endswith(f"input.{extension}")


def test_a_timestamp_of_another_time_zone_is_written_in_utc() -> None:
    fields = example_fields("job.json") | {
        "submitted_at": "2026-11-15T11:00:00+01:00",
        "expires_at": "2026-11-15T11:01:00+01:00",
    }

    job = Job.model_validate_json(json.dumps(fields))

    assert json.loads(job.model_dump_json()) == example_fields("job.json")


def test_a_job_expires_at_its_deadline() -> None:
    job = build_job(expires_at=NOW + timedelta(seconds=30))

    assert not job.is_expired(NOW + timedelta(seconds=29, milliseconds=999))
    assert job.is_expired(NOW + timedelta(seconds=30))
    assert job.is_expired(NOW + timedelta(hours=1))


@pytest.mark.parametrize(
    ("message", "job_id"),
    [
        (json.dumps({"job_id": JOB_ID, "schema_version": 99}), JOB_ID),
        (json.dumps({"job_id": JOB_ID}), JOB_ID),
        (json.dumps({"job_id": JOB_ID.upper()}), None),
        (json.dumps({"job_id": 42}), None),
        (json.dumps({"schema_version": 1}), None),
        (json.dumps([JOB_ID]), None),
        ("not json", None),
        ("", None),
    ],
)
def test_the_job_id_of_an_invalid_message_is_used_only_if_valid(
    message: str, job_id: str | None
) -> None:
    assert extract_job_id(message) == job_id


@pytest.mark.parametrize(
    "message",
    [
        "[" * (MESSAGE_MAX_BYTES - 1),
        '{"job_id": "' + JOB_ID + '", "extra": ' + "[" * 15_000,
        '{"a":' * 3_000,
    ],
    ids=["arrays", "arrays after a valid job id", "objects"],
)
def test_a_message_nested_too_deep_to_be_parsed_has_no_job_id(message: str) -> None:
    # The JSON parser gives up with a RecursionError, which is not a ValueError.
    assert len(message) <= MESSAGE_MAX_BYTES
    assert extract_job_id(message) is None


@pytest.mark.parametrize(
    ("model", "name"),
    [
        (Event, "event-done.json"),
        (Event, "event-error.json"),
        (ResultFile, "result-file.json"),
    ],
)
def test_a_document_without_its_version_is_refused(
    model: type[Event] | type[ResultFile], name: str
) -> None:
    fields = example_fields(name)
    del fields["schema_version"]

    with pytest.raises(ValidationError) as error:
        model.model_validate_json(json.dumps(fields))

    assert broken_fields(error.value) == {"schema_version"}


def test_an_event_leaves_the_error_out_unless_the_job_failed() -> None:
    event = Event(
        schema_version=SCHEMA_VERSION,
        job_id=JOB_ID,
        attempt=1,
        status=EventStatus.DONE,
        emitted_at=NOW,
    )

    assert json.loads(event.to_json()) == {
        "schema_version": 1,
        "job_id": JOB_ID,
        "attempt": 1,
        "status": "done",
        "emitted_at": "2026-11-15T10:00:00.000Z",
    }


@pytest.mark.parametrize("status", [EventStatus.PROCESSING, EventStatus.DONE])
def test_an_error_is_refused_on_an_event_that_is_not_an_error(
    status: EventStatus,
) -> None:
    error = EventError(code=ErrorCode.INFERENCE_FAILED, message="Inference failed")

    with pytest.raises(ValidationError):
        Event(
            schema_version=SCHEMA_VERSION,
            job_id=JOB_ID,
            attempt=1,
            status=status,
            emitted_at=NOW,
            error=error,
        )


def test_an_error_event_needs_its_error() -> None:
    with pytest.raises(ValidationError):
        Event(
            schema_version=SCHEMA_VERSION,
            job_id=JOB_ID,
            attempt=1,
            status=EventStatus.ERROR,
            emitted_at=NOW,
        )


@pytest.mark.parametrize(
    "changes",
    [
        {"schema_version": 2},
        {"status": "pending"},
        {"status": "timeout"},
        {"attempt": 0},
        {"attempt": "1"},
        {"attempt": True},
        {"attempt": None},
        {"job_id": "not-a-uuid"},
        {"emitted_at": "2026-11-15T10:00:03"},
        {"result": {"name": "Pikachu"}},
        {"error": {"code": "UNKNOWN_CODE", "message": "Something"}},
        {"error": {"code": "no_card_detected", "message": "Something"}},
        {"error": {"code": "NO_CARD_DETECTED", "message": ""}},
        {"error": {"code": "NO_CARD_DETECTED", "message": "line\nbreak"}},
        {
            "error": {
                "code": "NO_CARD_DETECTED",
                "message": "x" * (ERROR_MESSAGE_MAX_LENGTH + 1),
            }
        },
        {"error": {"code": "NO_CARD_DETECTED", "message": "Text", "stack": "..."}},
    ],
)
def test_an_event_off_contract_is_refused(changes: dict[str, Any]) -> None:
    message = json.dumps(example_fields("event-error.json") | changes)

    with pytest.raises(ValidationError):
        Event.model_validate_json(message)


@pytest.mark.parametrize(
    "name", ["event-processing.json", "event-done.json", "event-error.json"]
)
def test_an_event_says_which_attempt_it_answers(name: str) -> None:
    fields = example_fields(name)
    del fields["attempt"]

    with pytest.raises(ValidationError) as error:
        Event.model_validate_json(json.dumps(fields))

    assert broken_fields(error.value) == {"attempt"}


@pytest.mark.parametrize(
    ("message", "attempt"),
    [
        (json.dumps({"attempt": 2, "schema_version": 99}), 2),
        (json.dumps({"attempt": 0}), None),
        (json.dumps({"attempt": "2"}), None),
        (json.dumps({"attempt": True}), None),
        (json.dumps({"attempt": 2.0}), None),
        (json.dumps({"job_id": JOB_ID}), None),
        (json.dumps([2]), None),
        ("not json", None),
    ],
)
def test_the_attempt_of_an_invalid_message_is_used_only_if_readable(
    message: str, attempt: int | None
) -> None:
    assert extract_attempt(message) == attempt


def test_the_retryable_codes_are_the_ones_of_the_contract() -> None:
    listed = example_fields("retryable-error-codes.json")["retryable_error_codes"]

    assert RETRYABLE_ERROR_CODES == set(listed)


def test_a_card_nobody_could_read_is_still_a_result() -> None:
    result = CardResult(confidence=0.0, model_version="stub", processing_ms=0)

    assert json.loads(result.model_dump_json()) == {
        "name": None,
        "set_code": None,
        "set_number": None,
        "language": None,
        "rarity": None,
        "confidence": 0.0,
        "model_version": "stub",
        "processing_ms": 0,
    }


@pytest.mark.parametrize(
    "changes",
    [
        {"name": ""},
        {"name": " Pikachu"},
        {"name": "Pika\nchu"},
        {"name": "Pika​chu"},
        {"name": "x" * (CARD_NAME_MAX_LENGTH + 1)},
        {"name": 25},
        {"set_code": ""},
        {"set_number": "\t036/167"},
        {"language": "de"},
        {"language": "FR"},
        {"rarity": ""},
        {"confidence": -0.1},
        {"confidence": 1.1},
        {"confidence": float("nan")},
        {"confidence": "0.9"},
        {"model_version": ""},
        {"processing_ms": -1},
        {"processing_ms": 12.5},
        {"processing_ms": PROCESSING_MS_MAX + 1},
        {"grade": "PSA 10"},
    ],
)
def test_a_card_reading_off_contract_is_refused(changes: dict[str, Any]) -> None:
    values: dict[str, Any] = {
        "name": "Pikachu",
        "confidence": 0.9,
        "model_version": "stub",
        "processing_ms": 12,
    }

    with pytest.raises(ValidationError):
        CardResult(**(values | changes))


@pytest.mark.parametrize("missing", ["confidence", "model_version", "processing_ms"])
def test_a_result_always_says_how_it_was_produced(missing: str) -> None:
    result = example_fields("result-file.json")
    del result["result"][missing]

    with pytest.raises(ValidationError):
        ResultFile.model_validate_json(json.dumps(result))


def test_a_result_file_with_an_extra_field_is_refused() -> None:
    result = example_fields("result-file.json") | {"user_id": "42"}

    with pytest.raises(ValidationError):
        ResultFile.model_validate_json(json.dumps(result))
