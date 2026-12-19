"""The three documents of the Backend <-> Worker OCR contract.

Reference: docs/AI/workflow/contrat-backend-worker-ocr.md §5. The job is read from
Redis, the status events are published to Redis, the result file is written to the
shared volume. A document that does not follow the contract (unknown version, extra
field, invalid value) is refused, never interpreted.
"""

import json
import unicodedata
from datetime import UTC, datetime
from enum import StrEnum
from typing import Annotated, Literal, Self

from pydantic import (
    AfterValidator,
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    PlainSerializer,
    StringConstraints,
    TypeAdapter,
    ValidationError,
    model_validator,
)
from pydantic_core import PydanticCustomError

from app.jobs.contract import (
    CARD_NAME_MAX_LENGTH,
    ERROR_MESSAGE_MAX_LENGTH,
    IMAGE_BASENAME,
    IMAGE_EXTENSIONS,
    IMAGE_PATH_MAX_LENGTH,
    JOB_ID_PATTERN,
    JOBS_DIRECTORY,
    MODEL_VERSION_MAX_LENGTH,
    PROCESSING_MS_MAX,
    RARITY_MAX_LENGTH,
    SCHEMA_VERSION,
    SET_CODE_MAX_LENGTH,
    SET_NUMBER_MAX_LENGTH,
)

# Strict: no type is guessed ("1" is not 1). Extra fields are refused.
_CONTRACT_CONFIG = ConfigDict(frozen=True, extra="forbid", strict=True)


def _known_version(value: int) -> int:
    if value != SCHEMA_VERSION:
        raise ValueError("unknown schema_version")
    return value


def _format_timestamp(value: datetime) -> str:
    """ISO 8601 in UTC with milliseconds, like the backend: 2026-11-15T10:00:04.200Z."""
    return (
        value.astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    )


def _has_no_control_character(value: str) -> str:
    # Unicode category C: control, format (invisible), private use, unassigned.
    if any(unicodedata.category(character).startswith("C") for character in value):
        raise ValueError("control or invisible character")
    return value


def _does_not_start_with_a_space(value: str) -> str:
    if value[:1].isspace():
        raise ValueError("leading whitespace")
    return value


SchemaVersion = Annotated[int, AfterValidator(_known_version)]
JobId = Annotated[str, StringConstraints(pattern=JOB_ID_PATTERN)]
# 1 for the first try, incremented by the backend each time it queues the job again.
Attempt = Annotated[int, Field(ge=1)]
# A time zone is mandatory: a bare local time is ambiguous.
Timestamp = Annotated[
    AwareDatetime, PlainSerializer(_format_timestamp, return_type=str, when_used="json")
]
ImageMimeType = Literal["image/jpeg", "image/png", "image/webp"]
Language = Literal["fr", "en"]

_JOB_ID = TypeAdapter(JobId)
_ATTEMPT = TypeAdapter(Attempt)


# Text read off a card ends up in the backend's logs and catalogue queries: no
# control character, and it cannot start with a space.
_NO_CONTROL_CHARACTER = AfterValidator(_has_no_control_character)
_NO_LEADING_SPACE = AfterValidator(_does_not_start_with_a_space)

CardName = Annotated[
    str,
    StringConstraints(min_length=1, max_length=CARD_NAME_MAX_LENGTH),
    _NO_CONTROL_CHARACTER,
    _NO_LEADING_SPACE,
]
SetCode = Annotated[
    str,
    StringConstraints(min_length=1, max_length=SET_CODE_MAX_LENGTH),
    _NO_CONTROL_CHARACTER,
    _NO_LEADING_SPACE,
]
SetNumber = Annotated[
    str,
    StringConstraints(min_length=1, max_length=SET_NUMBER_MAX_LENGTH),
    _NO_CONTROL_CHARACTER,
    _NO_LEADING_SPACE,
]
Rarity = Annotated[
    str,
    StringConstraints(min_length=1, max_length=RARITY_MAX_LENGTH),
    _NO_CONTROL_CHARACTER,
    _NO_LEADING_SPACE,
]
ModelVersion = Annotated[
    str,
    StringConstraints(min_length=1, max_length=MODEL_VERSION_MAX_LENGTH),
    _NO_CONTROL_CHARACTER,
    _NO_LEADING_SPACE,
]
ErrorMessage = Annotated[
    str,
    StringConstraints(min_length=1, max_length=ERROR_MESSAGE_MAX_LENGTH),
    _NO_CONTROL_CHARACTER,
]


class Job(BaseModel):
    """Backend -> worker, on the jobs stream (contract §5.1). No user data in it."""

    model_config = _CONTRACT_CONFIG

    schema_version: SchemaVersion
    job_id: JobId
    # Relative to the root of the shared volume. Only ever jobs/<job_id>/input.<ext>.
    image_path: Annotated[str, StringConstraints(max_length=IMAGE_PATH_MAX_LENGTH)]
    image_mime_type: ImageMimeType
    attempt: Attempt
    submitted_at: Timestamp
    # From this moment on, nobody waits for the answer any more.
    expires_at: Timestamp

    @model_validator(mode="after")
    def _check_consistency(self) -> Self:
        # The path is derived from the job id and the format. The worker never opens
        # another one, whatever the message says (no "..", no absolute path).
        # The error type names the faulty field: these checks have no location of
        # their own, and the worker logs field names (never values).
        extension = IMAGE_EXTENSIONS[self.image_mime_type]
        expected = f"{JOBS_DIRECTORY}/{self.job_id}/{IMAGE_BASENAME}.{extension}"
        if self.image_path != expected:
            raise PydanticCustomError(
                "image_path", "image_path does not match job_id and image_mime_type"
            )
        if self.expires_at <= self.submitted_at:
            raise PydanticCustomError(
                "expires_at", "expires_at must be after submitted_at"
            )
        return self

    def is_expired(self, now: datetime) -> bool:
        return now >= self.expires_at


def _json_object(message: str) -> dict[str, object]:
    """The fields of a message, none when it is not a JSON object."""
    try:
        payload = json.loads(message)
    except (ValueError, RecursionError):
        # RecursionError: a message nested thousands of levels deep ("[[[[...").
        return {}
    return payload if isinstance(payload, dict) else {}


def extract_job_id(message: str) -> str | None:
    """The job id of a message that is not a valid Job, when it holds a usable one.

    Lets the worker answer `INVALID_JOB` to the backend instead of staying silent
    until the job times out.
    """
    try:
        return _JOB_ID.validate_python(_json_object(message).get("job_id"))
    except ValidationError:
        return None


def extract_attempt(message: str) -> int | None:
    """The attempt of a message that is not a valid Job, when it can be read."""
    try:
        return _ATTEMPT.validate_python(
            _json_object(message).get("attempt"), strict=True
        )
    except ValidationError:
        return None


class EventStatus(StrEnum):
    """Statuses a worker publishes. `pending` and `timeout` are the backend's own."""

    PROCESSING = "processing"
    DONE = "done"
    ERROR = "error"


class ErrorCode(StrEnum):
    """Failures a worker reports (contract §6.2). The backend decides what to retry."""

    INVALID_JOB = "INVALID_JOB"
    IMAGE_NOT_FOUND = "IMAGE_NOT_FOUND"
    IMAGE_UNREADABLE = "IMAGE_UNREADABLE"
    NO_CARD_DETECTED = "NO_CARD_DETECTED"
    JOB_EXPIRED = "JOB_EXPIRED"
    MODEL_UNAVAILABLE = "MODEL_UNAVAILABLE"
    INFERENCE_FAILED = "INFERENCE_FAILED"


# Failures the backend may queue again (contract §6.2). Whether a failure can be
# retried is fixed by its code: the event carries no `retryable` field.
RETRYABLE_ERROR_CODES = frozenset(
    {ErrorCode.MODEL_UNAVAILABLE, ErrorCode.INFERENCE_FAILED}
)


class EventError(BaseModel):
    model_config = _CONTRACT_CONFIG

    code: ErrorCode
    # For the logs only: no path of the volume, no user data.
    message: ErrorMessage


class Event(BaseModel):
    """Worker -> backend, on the events stream (contract §5.2). Never the result."""

    model_config = _CONTRACT_CONFIG

    # No default: a document without its version is off contract, like for the backend.
    schema_version: SchemaVersion
    job_id: JobId
    # The attempt of the job the event answers. The backend ignores the error of an
    # earlier attempt. None only for a job too broken to tell it (contract §5.2).
    attempt: Attempt | None = None
    status: EventStatus
    emitted_at: Timestamp
    # Present if and only if the status is `error`.
    error: EventError | None = None

    @model_validator(mode="after")
    def _check_error_matches_status(self) -> Self:
        if (self.status is EventStatus.ERROR) != (self.error is not None):
            raise ValueError("error does not match status")
        return self

    @model_validator(mode="after")
    def _check_attempt_is_told(self) -> Self:
        invalid_job = (
            self.error is not None and self.error.code is ErrorCode.INVALID_JOB
        )
        if self.attempt is None and not invalid_job:
            raise PydanticCustomError("attempt", "attempt is required")
        return self

    def to_json(self) -> str:
        # `error` is left out of the other statuses, and an unreadable `attempt` of
        # an INVALID_JOB, as in the contract's examples.
        return self.model_dump_json(exclude_none=True)


class CardResult(BaseModel):
    """What was read off the card. An unreadable field is null: no guess."""

    model_config = _CONTRACT_CONFIG

    name: CardName | None = None
    # As printed (`TWM FR`, `036/167`): not catalogue identifiers, zeros kept.
    set_code: SetCode | None = None
    set_number: SetNumber | None = None
    language: Language | None = None
    rarity: Rarity | None = None
    # Overall score, from 0 (a guess) to 1 (certain).
    confidence: float = Field(ge=0, le=1, allow_inf_nan=False)
    model_version: ModelVersion
    # Inference only, without the time spent waiting in the queue.
    processing_ms: int = Field(ge=0, le=PROCESSING_MS_MAX)


class ResultFile(BaseModel):
    """Worker -> backend, in jobs/<job_id>/result.json (contract §5.3). `done` only."""

    model_config = _CONTRACT_CONFIG

    # No default: a file without its version is not a result (see read_result).
    schema_version: SchemaVersion
    job_id: JobId
    produced_at: Timestamp
    result: CardResult

    def to_json(self) -> str:
        # Unread fields are written as explicit nulls, as in the contract's examples.
        return self.model_dump_json()
