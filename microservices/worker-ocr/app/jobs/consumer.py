import logging
import threading
import time
from datetime import UTC, datetime

from pydantic import JsonValue, TypeAdapter, ValidationError
from redis.exceptions import RedisError

from app.inference.engine import InferenceEngine, InferenceError
from app.jobs.models import (
    Job,
    JobError,
    JobErrorCode,
    JobResult,
    JobStatus,
    extract_job_id,
)
from app.jobs.queue import JobQueue
from app.jobs.store import JobStore

logger = logging.getLogger(__name__)

# Pause before trying again when Redis does not answer.
REDIS_RETRY_DELAY_SECONDS = 2.0

_INTERNAL_ERROR_MESSAGE = "Unexpected error during inference"
_INVALID_MESSAGE_MESSAGE = "Invalid job message: image_path is missing or invalid"
_MAX_ATTEMPTS_MESSAGE = "Job abandoned: the worker stopped too many times on it"

_FINISHED_STATUSES = frozenset({JobStatus.DONE, JobStatus.ERROR})

# What a job result can hold. Checked on the engine output inside the job's error
# handling: a model returning, say, numpy types fails that job, not the worker.
_ENGINE_OUTPUT = TypeAdapter(dict[str, JsonValue])


class JobConsumer:
    """Takes the jobs one by one from the queue and runs the inference on each.

    Status of a job: pending (set by the producer) -> processing -> done | error.
    A failing job never stops the worker; a Redis outage is waited out.
    """

    def __init__(
        self,
        queue: JobQueue,
        store: JobStore,
        engine: InferenceEngine,
        *,
        block_timeout: int,
        max_attempts: int,
    ) -> None:
        self._queue = queue
        self._store = store
        self._engine = engine
        self._block_timeout = block_timeout
        self._max_attempts = max_attempts
        self._stop_requested = threading.Event()

    def stop(self) -> None:
        """Asks the loop to end once the current job is over."""
        self._stop_requested.set()

    def run(self) -> None:
        logger.info("Worker started", extra={"engine": self._engine.name})
        # Jobs left in the processing list are only ours to take back when no job is
        # running: at startup, and after a Redis outage that interrupted one.
        recovery_needed = True
        while not self._stop_requested.is_set():
            try:
                if recovery_needed:
                    self._requeue_interrupted_jobs()
                    recovery_needed = False
                message = self._queue.claim(self._block_timeout)
                if message is not None:
                    self._handle(message)
            except RedisError as error:
                logger.warning(
                    "Redis unavailable, retrying",
                    extra={"error_type": type(error).__name__},
                )
                recovery_needed = True
                self._stop_requested.wait(REDIS_RETRY_DELAY_SECONDS)
        logger.info("Worker stopped")

    def _requeue_interrupted_jobs(self) -> None:
        count = self._queue.requeue_interrupted()
        if count > 0:
            logger.warning(
                "Interrupted jobs put back in the queue", extra={"jobs": count}
            )

    def _handle(self, raw: bytes) -> None:
        try:
            message = raw.decode("utf-8")
        except UnicodeDecodeError:
            # Not even text: dropped with its exact bytes, so it cannot block the queue.
            logger.error(
                "Unreadable job message dropped", extra={"message_size": len(raw)}
            )
            self._queue.ack(raw)
            return

        try:
            job = Job.model_validate_json(message)
        except ValidationError:
            self._reject(message)
            self._queue.ack(raw)
            return

        if self._store.get_status(job.job_id) in _FINISHED_STATUSES:
            # Its result is already stored: only the acknowledgement was lost (Redis
            # cut between the two). Running it again could overwrite a good result.
            logger.warning(
                "Finished job found in the queue, not run again",
                extra={"job_id": job.job_id},
            )
            self._queue.ack(raw)
            return

        attempt = self._store.register_attempt(job.job_id)
        if attempt > self._max_attempts:
            result = self._abandon(job)
        else:
            self._store.set_status(job.job_id, JobStatus.PROCESSING)
            logger.info("Job started", extra={"job_id": job.job_id, "attempt": attempt})
            result = self._execute(job)

        self._store.save_result(result)
        self._queue.ack(raw)
        logger.info(
            "Job finished",
            extra={
                "job_id": job.job_id,
                "status": result.status.value,
                "duration_ms": result.duration_ms,
                "error_code": result.error.code.value if result.error else None,
            },
        )

    def _execute(self, job: Job) -> JobResult:
        started_at = datetime.now(UTC)
        start = time.perf_counter()
        data: dict[str, JsonValue] | None = None
        error: JobError | None = None
        try:
            data = _ENGINE_OUTPUT.validate_python(self._engine.predict(job.image_path))
        except InferenceError as inference_error:
            error = JobError(
                code=JobErrorCode.INFERENCE_FAILED, message=str(inference_error)
            )
        except Exception:
            # Any model or library failure: the job fails, the worker carries on.
            logger.exception(
                "Unexpected error during inference", extra={"job_id": job.job_id}
            )
            error = JobError(
                code=JobErrorCode.INTERNAL_ERROR, message=_INTERNAL_ERROR_MESSAGE
            )
        duration_ms = round((time.perf_counter() - start) * 1000)
        return JobResult(
            job_id=job.job_id,
            status=JobStatus.ERROR if error else JobStatus.DONE,
            data=data,
            error=error,
            started_at=started_at,
            finished_at=datetime.now(UTC),
            duration_ms=duration_ms,
        )

    def _reject(self, message: str) -> None:
        """An invalid message: failed for the producer when its job_id is usable."""
        job_id = extract_job_id(message)
        if job_id is None:
            # No usable job_id: there is no status to update, the message is dropped.
            logger.error(
                "Invalid job message dropped", extra={"message_size": len(message)}
            )
            return
        logger.error("Invalid job message rejected", extra={"job_id": job_id})
        self._store.save_result(
            self._failed_without_running(
                job_id, JobErrorCode.INVALID_MESSAGE, _INVALID_MESSAGE_MESSAGE
            )
        )

    def _abandon(self, job: Job) -> JobResult:
        """A job that keeps interrupting the worker is failed instead of retried."""
        logger.error(
            "Job abandoned after too many attempts",
            extra={"job_id": job.job_id, "max_attempts": self._max_attempts},
        )
        return self._failed_without_running(
            job.job_id, JobErrorCode.MAX_ATTEMPTS_EXCEEDED, _MAX_ATTEMPTS_MESSAGE
        )

    @staticmethod
    def _failed_without_running(
        job_id: str, code: JobErrorCode, message: str
    ) -> JobResult:
        now = datetime.now(UTC)
        return JobResult(
            job_id=job_id,
            status=JobStatus.ERROR,
            error=JobError(code=code, message=message),
            started_at=now,
            finished_at=now,
            duration_ms=0,
        )
