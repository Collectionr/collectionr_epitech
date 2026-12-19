import logging
import re
import threading
import time
from collections.abc import Callable
from datetime import UTC, datetime

from pydantic import ValidationError
from redis.exceptions import RedisError

from app.inference.engine import (
    ImageUnreadableError,
    InferenceEngine,
    InferenceError,
    ModelUnavailableError,
    NoCardDetectedError,
)
from app.jobs.contract import MESSAGE_MAX_BYTES, SCHEMA_VERSION
from app.jobs.events import EventPublisher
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
from app.jobs.queue import Delivery, JobQueue
from app.jobs.volume import SharedVolume

logger = logging.getLogger(__name__)

# Pause before trying again when Redis does not answer.
REDIS_RETRY_DELAY_SECONDS = 2.0

# Text of an error event. It is for the backend's logs: fixed per code, so that no
# path of the volume, user data or library message can ever end up in it.
_ERROR_MESSAGES = {
    ErrorCode.INVALID_JOB: "Job message does not follow the contract",
    ErrorCode.IMAGE_NOT_FOUND: "Image not found in the shared volume",
    ErrorCode.IMAGE_UNREADABLE: "Image could not be decoded",
    ErrorCode.NO_CARD_DETECTED: "No card found in the image",
    ErrorCode.JOB_EXPIRED: "Job taken after its deadline",
    ErrorCode.MODEL_UNAVAILABLE: "Model is not available",
    ErrorCode.INFERENCE_FAILED: "Inference failed",
}

# What an engine failure is called in the contract; any other one is INFERENCE_FAILED.
_ENGINE_ERROR_CODES: tuple[tuple[type[InferenceError], ErrorCode], ...] = (
    (ImageUnreadableError, ErrorCode.IMAGE_UNREADABLE),
    (NoCardDetectedError, ErrorCode.NO_CARD_DETECTED),
    (ModelUnavailableError, ErrorCode.MODEL_UNAVAILABLE),
)

# Invalid fields are logged by name. A name can come from the message itself (an
# unknown field): it is made harmless and the list is kept short.
_UNSAFE_FIELD_CHARACTERS = re.compile(r"[^A-Za-z0-9_.]")
_FIELD_NAME_MAX_LENGTH = 60
_MAX_REPORTED_FIELDS = 10


def _now() -> datetime:
    return datetime.now(UTC)


def _invalid_fields(error: ValidationError) -> list[str]:
    """Names of the fields that broke the contract, never their values."""
    names = {
        ".".join(str(part) for part in detail["loc"]) or detail["type"]
        for detail in error.errors(include_input=False, include_context=False)
    }
    harmless = {
        _UNSAFE_FIELD_CHARACTERS.sub("?", name)[:_FIELD_NAME_MAX_LENGTH]
        for name in names
    }
    return sorted(harmless)[:_MAX_REPORTED_FIELDS]


def _error_code(error: InferenceError) -> ErrorCode:
    for error_type, code in _ENGINE_ERROR_CODES:
        if isinstance(error, error_type):
            return code
    return ErrorCode.INFERENCE_FAILED


def _clean(text: str | None) -> str | None:
    """Text read by the model, without the whitespace an OCR leaves around it.

    Line breaks and runs of spaces become one space. Nothing left is an unread
    field (contract §5.3): it must not fail the whole job.
    """
    if text is None:
        return None
    return " ".join(text.split()) or None


class JobConsumer:
    """Takes the jobs one by one from the queue and runs the inference on each.

    Life of a job (contract §2): `processing` is published, the image is read from
    the shared volume, the result file is written there, `done` or `error` is
    published, the image is deleted and the job is acknowledged. Redis only carries
    the status, never the result. The image is kept after a failure the backend may
    queue again: the next attempt reads it.

    A failing job never stops the worker; a Redis outage is waited out. Redis may
    deliver a job twice: handling it again is harmless (contract §1, §7).
    """

    def __init__(
        self,
        queue: JobQueue,
        events: EventPublisher,
        volume: SharedVolume,
        engine: InferenceEngine,
        *,
        block_timeout: int,
        claim_min_idle: int,
        clock: Callable[[], datetime] = _now,
    ) -> None:
        self._queue = queue
        self._events = events
        self._volume = volume
        self._engine = engine
        self._block_timeout = block_timeout
        self._claim_min_idle = claim_min_idle
        self._clock = clock
        self._stop_requested = threading.Event()

    def stop(self) -> None:
        """Asks the loop to end once the current job is over."""
        self._stop_requested.set()

    def run(self) -> None:
        logger.info("Worker started", extra={"engine": self._engine.name})
        # Jobs this worker left unacknowledged are taken back when none is running:
        # at startup, and after a Redis outage that interrupted one.
        recovery_needed = True
        while not self._stop_requested.is_set():
            try:
                if recovery_needed:
                    self._resume_unfinished_jobs()
                    recovery_needed = False
                self._take_over_abandoned_jobs()
                if self._stop_requested.is_set():
                    break
                delivery = self._queue.claim(self._block_timeout)
                if delivery is not None:
                    self._handle(delivery)
            except RedisError as error:
                logger.warning(
                    "Redis unavailable, retrying",
                    extra={"error_type": type(error).__name__},
                )
                recovery_needed = True
                self._stop_requested.wait(REDIS_RETRY_DELAY_SECONDS)
        logger.info("Worker stopped")

    def _resume_unfinished_jobs(self) -> None:
        # The group may be missing: first start, or a Redis that lost its data.
        self._queue.ensure_group()
        deliveries = self._queue.claim_unfinished()
        if deliveries:
            logger.warning(
                "Unfinished jobs taken back", extra={"jobs": len(deliveries)}
            )
        self._handle_all(deliveries)

    def _take_over_abandoned_jobs(self) -> None:
        deliveries = self._queue.claim_abandoned(self._claim_min_idle)
        if deliveries:
            logger.warning(
                "Jobs of a stopped worker taken over", extra={"jobs": len(deliveries)}
            )
        self._handle_all(deliveries)

    def _handle_all(self, deliveries: list[Delivery]) -> None:
        for delivery in deliveries:
            if self._stop_requested.is_set():
                # Left unacknowledged: taken back at the next start.
                return
            self._handle(delivery)

    def _handle(self, delivery: Delivery) -> None:
        job = self._read_job(delivery)
        if job is not None:
            self._process(job)
        # Acknowledged in every case, an unusable message included: it would
        # otherwise come back forever.
        self._queue.ack(delivery)

    def _read_job(self, delivery: Delivery) -> Job | None:
        """The job of a delivery. None when its message is unusable (reported here)."""
        raw = delivery.payload
        if raw is None:
            logger.error("Job entry without payload dropped")
            return None
        if len(raw) > MESSAGE_MAX_BYTES:
            logger.error(
                "Oversized job message dropped", extra={"message_size": len(raw)}
            )
            return None
        try:
            message = raw.decode("utf-8")
        except UnicodeDecodeError:
            logger.error(
                "Unreadable job message dropped", extra={"message_size": len(raw)}
            )
            return None
        try:
            return Job.model_validate_json(message)
        except ValidationError as error:
            self._reject(message, _invalid_fields(error))
            return None

    def _reject(self, message: str, fields: list[str]) -> None:
        """A message off contract: `INVALID_JOB` for the backend if its id is usable."""
        job_id = extract_job_id(message)
        if job_id is None:
            # Nobody to answer to: an event needs a valid job id.
            logger.error(
                "Invalid job message dropped",
                extra={"message_size": len(message), "fields": fields},
            )
            return
        logger.error(
            "Invalid job message rejected", extra={"job_id": job_id, "fields": fields}
        )
        self._publish(
            job_id,
            extract_attempt(message),
            EventStatus.ERROR,
            ErrorCode.INVALID_JOB,
        )

    def _process(self, job: Job) -> None:
        if self._volume.read_result(job.job_id) is not None:
            # Delivered twice: the result is already written, only what followed was
            # lost (the event or the acknowledgement). `done` is published again and
            # the inference is not.
            logger.warning(
                "Job already has a result, not run again", extra={"job_id": job.job_id}
            )
            self._publish(job.job_id, job.attempt, EventStatus.DONE)
            self._delete_image(job)
            return

        if job.is_expired(self._clock()):
            # Nobody waits for the answer any more: the image is not even opened.
            logger.warning("Expired job not processed", extra={"job_id": job.job_id})
            self._publish(
                job.job_id, job.attempt, EventStatus.ERROR, ErrorCode.JOB_EXPIRED
            )
            self._delete_image(job)
            return

        self._publish(job.job_id, job.attempt, EventStatus.PROCESSING)
        logger.info("Job started", extra={"job_id": job.job_id, "attempt": job.attempt})
        failure, duration_ms = self._execute(job)
        # `done` only once the result file is complete on the volume: when the
        # backend receives it, the file is there.
        if failure is None:
            self._publish(job.job_id, job.attempt, EventStatus.DONE)
        else:
            self._publish(job.job_id, job.attempt, EventStatus.ERROR, failure)
        # After a failure the backend may queue again, the image stays: the next
        # attempt reads the same file. The backend removes the folder of the job
        # once it gives up (contract §6.2).
        if failure not in RETRYABLE_ERROR_CODES:
            self._delete_image(job)
        logger.info(
            "Job finished",
            extra={
                "job_id": job.job_id,
                "status": (EventStatus.DONE if failure is None else EventStatus.ERROR),
                "duration_ms": duration_ms,
                "error_code": failure,
            },
        )

    def _execute(self, job: Job) -> tuple[ErrorCode | None, int]:
        """Runs the inference and writes the result file.

        Returns the failure, None on success, and the inference time in milliseconds.
        """
        try:
            image_found = self._volume.has_image(job)
        except OSError:
            # The volume itself fails (access rights, I/O error): not a missing image.
            logger.exception(
                "Image could not be accessed", extra={"job_id": job.job_id}
            )
            return ErrorCode.INFERENCE_FAILED, 0
        if not image_found:
            return ErrorCode.IMAGE_NOT_FOUND, 0

        start = time.perf_counter()
        try:
            reading = self._engine.predict(self._volume.image_file(job))
            duration_ms = round((time.perf_counter() - start) * 1000)
            # Checked here, inside the error handling: a model returning values the
            # contract refuses (numpy types, overlong text) fails that job only.
            result = CardResult(
                name=_clean(reading.name),
                set_code=_clean(reading.set_code),
                set_number=_clean(reading.set_number),
                language=reading.language,
                rarity=_clean(reading.rarity),
                confidence=reading.confidence,
                model_version=self._engine.model_version,
                processing_ms=duration_ms,
            )
        except InferenceError as error:
            return _error_code(error), round((time.perf_counter() - start) * 1000)
        except Exception:
            # Any model or library failure: the job fails, the worker carries on.
            logger.exception(
                "Unexpected error during inference", extra={"job_id": job.job_id}
            )
            return ErrorCode.INFERENCE_FAILED, round(
                (time.perf_counter() - start) * 1000
            )

        try:
            self._volume.write_result(
                ResultFile(
                    schema_version=SCHEMA_VERSION,
                    job_id=job.job_id,
                    produced_at=self._clock(),
                    result=result,
                )
            )
        except OSError:
            logger.exception(
                "Result file could not be written", extra={"job_id": job.job_id}
            )
            return ErrorCode.INFERENCE_FAILED, duration_ms
        return None, duration_ms

    def _publish(
        self,
        job_id: str,
        attempt: int | None,
        status: EventStatus,
        failure: ErrorCode | None = None,
    ) -> None:
        error = (
            None
            if failure is None
            else EventError(code=failure, message=_ERROR_MESSAGES[failure])
        )
        self._events.publish(
            Event(
                schema_version=SCHEMA_VERSION,
                job_id=job_id,
                attempt=attempt,
                status=status,
                emitted_at=self._clock(),
                error=error,
            )
        )

    def _delete_image(self, job: Job) -> None:
        try:
            self._volume.delete_image(job)
        except OSError:
            # Not worth failing the job: the backend's fallback cleanup removes the
            # folder of a job a while after its deadline.
            logger.exception("Image could not be deleted", extra={"job_id": job.job_id})
