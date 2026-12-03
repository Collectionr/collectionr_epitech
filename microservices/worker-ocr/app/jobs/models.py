"""Job contract shared by the producer (the backend) and the worker."""

import json
from datetime import datetime
from enum import StrEnum
from typing import Annotated, Literal

from pydantic import (
    BaseModel,
    ConfigDict,
    JsonValue,
    StringConstraints,
    TypeAdapter,
    ValidationError,
)

# The id is part of Redis key names: restricted to a safe alphabet (a UUID fits).
JobId = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")]

_JOB_ID = TypeAdapter(JobId)


class JobStatus(StrEnum):
    PENDING = "pending"
    PROCESSING = "processing"
    DONE = "done"
    ERROR = "error"


class JobErrorCode(StrEnum):
    INFERENCE_FAILED = "inference_failed"
    INTERNAL_ERROR = "internal_error"
    INVALID_MESSAGE = "invalid_message"
    MAX_ATTEMPTS_EXCEEDED = "max_attempts_exceeded"


class Job(BaseModel):
    """Message pushed in the queue by the producer."""

    model_config = ConfigDict(frozen=True, extra="ignore")

    job_id: JobId
    # Path of the image, relative to the shared volume.
    image_path: Annotated[str, StringConstraints(min_length=1, max_length=512)]


def extract_job_id(message: str) -> str | None:
    """The job id of a message that is not a valid Job, when it holds a usable one.

    Lets the worker report the rejection to the producer instead of leaving the job
    `pending` until it expires.
    """
    try:
        payload = json.loads(message)
    except ValueError:
        return None
    if not isinstance(payload, dict):
        return None
    try:
        return _JOB_ID.validate_python(payload.get("job_id"))
    except ValidationError:
        return None


class JobError(BaseModel):
    code: JobErrorCode
    # Returned to the client: never an exception message or an internal detail.
    message: str


class JobResult(BaseModel):
    """What the worker stores once a job is over, successfully or not."""

    job_id: JobId
    status: Literal[JobStatus.DONE, JobStatus.ERROR]
    data: dict[str, JsonValue] | None = None
    error: JobError | None = None
    started_at: datetime
    finished_at: datetime
    duration_ms: int
