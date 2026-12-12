import logging
import tempfile
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path

import fakeredis
import pytest
from redis import Redis

from app.core.config import Settings
from app.inference.engine import (
    CardReading,
    ImageUnreadableError,
    InferenceEngine,
    InferenceError,
    ModelUnavailableError,
    NoCardDetectedError,
)
from app.jobs.consumer import JobConsumer
from app.jobs.contract import PAYLOAD_FIELD, SCHEMA_VERSION
from app.jobs.events import EventPublisher
from app.jobs.models import Event, Job
from app.jobs.queue import Delivery, JobQueue
from app.jobs.replies import as_entries
from app.jobs.volume import SharedVolume

REDIS_URL = "redis://:secret@localhost:6379/0"
JOBS_STREAM = "ocr:jobs"
EVENTS_STREAM = "ocr:events"
GROUP = "ocr-workers"
CONSUMER = "worker-1"
EVENTS_MAX_LENGTH = 1000
# Far above any test duration: only the tests about dead workers lower it.
CLAIM_MIN_IDLE = 3600

# The tests run at a fixed time: a job expires one minute later unless told otherwise.
NOW = datetime(2026, 11, 15, 10, 0, 0, tzinfo=UTC)
JOB_LIFETIME = timedelta(seconds=60)

# The contract's examples are the fixtures: the worker must read and write exactly
# what docs/AI/workflow/contrat-backend-worker-ocr.md shows.
CONTRACT_EXAMPLES = (
    Path(__file__).resolve().parents[3] / "docs/AI/workflow/exemples-contrat-ocr"
)

READING = CardReading(
    name="Pikachu", set_number="058/102", language="en", confidence=0.9
)

# Content of an image file -> what the scripted engine does with it.
ENGINE_FAILURES: dict[bytes, Exception] = {
    b"fail": InferenceError("Text could not be read in /data/ocr/jobs"),
    b"unreadable": ImageUnreadableError("Truncated JPEG"),
    b"no-card": NoCardDetectedError("Nothing looks like a card"),
    b"no-model": ModelUnavailableError("CUDA out of memory on device 0"),
    b"crash": RuntimeError("CUDA out of memory on device 0"),
}


def build_settings(**overrides: object) -> Settings:
    """Settings built from explicit values only: no `.env`, no surprise."""
    values = {
        "redis_url": REDIS_URL,
        "ocr_shared_dir": tempfile.gettempdir(),
        **overrides,
    }
    return Settings(_env_file=None, **values)  # type: ignore[arg-type]


def build_job(
    job_id: str | None = None,
    *,
    expires_at: datetime | None = None,
    attempt: int = 1,
) -> Job:
    """A job as the backend builds it."""
    job_id = job_id or str(uuid.uuid4())
    return Job(
        schema_version=SCHEMA_VERSION,
        job_id=job_id,
        image_path=f"jobs/{job_id}/input.jpg",
        image_mime_type="image/jpeg",
        attempt=attempt,
        submitted_at=NOW,
        expires_at=expires_at or NOW + JOB_LIFETIME,
    )


class ScriptedEngine:
    """Engine double: the content of the image file decides what happens."""

    name = "scripted"
    model_version = "scripted-1"

    def __init__(self) -> None:
        # Job ids, in the order the engine was called.
        self.calls: list[str] = []
        self.on_predict: Callable[[Path], None] = lambda image: None
        # What the engine reads off an image that triggers no failure.
        self.reading = READING

    def load(self) -> None:
        """Nothing to load."""

    def predict(self, image: Path) -> CardReading:
        self.calls.append(image.parent.name)
        self.on_predict(image)
        failure = ENGINE_FAILURES.get(image.read_bytes())
        if failure is not None:
            raise failure
        return self.reading


class DrainingQueue(JobQueue):
    """Calls `on_empty` instead of blocking once no job is waiting.

    Wired to `JobConsumer.stop`, it makes `run()` return when the queue is drained.
    """

    def __init__(self, client: Redis, *, consumer: str = CONSUMER) -> None:
        super().__init__(client, stream=JOBS_STREAM, group=GROUP, consumer=consumer)
        self.on_empty: Callable[[], None] = lambda: None

    def claim(self, timeout: int) -> Delivery | None:
        delivery = self._claim_new(block_milliseconds=None)
        if delivery is None:
            self.on_empty()
        return delivery


@dataclass
class Worker:
    """A consumer wired to the in-memory Redis and a temporary shared volume."""

    consumer: JobConsumer
    queue: DrainingQueue
    events: EventPublisher
    volume: SharedVolume
    engine: ScriptedEngine
    client: Redis
    root: Path

    def submit(self, content: bytes | None = b"card", job: Job | None = None) -> Job:
        """What the backend does: the image in the volume, then the job in Redis.

        `content=None` queues the job without writing its image.
        """
        job = job or build_job()
        if content is not None:
            image = self.volume.image_file(job)
            image.parent.mkdir(parents=True, exist_ok=True)
            image.write_bytes(content)
        self.queue.enqueue(job)
        return job

    def push_raw(self, payload: bytes | str) -> None:
        """A job message as is, valid or not."""
        self.client.xadd(JOBS_STREAM, {PAYLOAD_FIELD: payload})

    def published(self) -> list[Event]:
        """Every event published so far, oldest first, read as the backend would."""
        return [
            Event.model_validate_json(fields[PAYLOAD_FIELD.encode()])
            for fields in entries_of(self.client, EVENTS_STREAM)
        ]

    def statuses_of(self, job: Job | str) -> list[str]:
        """Statuses published for a job, an error being written `error:<CODE>`."""
        job_id = job if isinstance(job, str) else job.job_id
        return [
            event.status if event.error is None else f"error:{event.error.code}"
            for event in self.published()
            if event.job_id == job_id
        ]


def build_consumer(
    client: Redis,
    root: Path,
    engine: InferenceEngine,
    *,
    consumer: str = CONSUMER,
    claim_min_idle: int = CLAIM_MIN_IDLE,
    clock: Callable[[], datetime] = lambda: NOW,
) -> tuple[JobConsumer, DrainingQueue, EventPublisher, SharedVolume]:
    """A consumer whose `run()` processes the waiting jobs, then returns."""
    queue = DrainingQueue(client, consumer=consumer)
    events = EventPublisher(client, stream=EVENTS_STREAM, max_length=EVENTS_MAX_LENGTH)
    volume = SharedVolume(root)
    job_consumer = JobConsumer(
        queue,
        events,
        volume,
        engine,
        block_timeout=1,
        claim_min_idle=claim_min_idle,
        clock=clock,
    )
    queue.on_empty = job_consumer.stop
    return job_consumer, queue, events, volume


def build_worker(
    client: Redis,
    root: Path,
    *,
    consumer: str = CONSUMER,
    claim_min_idle: int = CLAIM_MIN_IDLE,
    clock: Callable[[], datetime] = lambda: NOW,
) -> Worker:
    """A worker on the scripted engine. Its `run()` stops it for good: a test that
    needs a second run (a restart, another worker) builds a second one."""
    engine = ScriptedEngine()
    job_consumer, queue, events, volume = build_consumer(
        client,
        root,
        engine,
        consumer=consumer,
        claim_min_idle=claim_min_idle,
        clock=clock,
    )
    return Worker(job_consumer, queue, events, volume, engine, client, root)


def entries_of(client: Redis, stream: str) -> list[dict[bytes, bytes]]:
    """Fields of every entry of a stream, oldest first, as Redis holds them."""
    return [fields or {} for _, fields in as_entries(client.xrange(stream))]


def logged(caplog: pytest.LogCaptureFixture, message: str) -> list[dict[str, object]]:
    """Fields of the log entries carrying this message, oldest first."""
    return [vars(record) for record in caplog.records if record.getMessage() == message]


@pytest.fixture
def info_logs(caplog: pytest.LogCaptureFixture) -> pytest.LogCaptureFixture:
    """Captured logs, the `info` ones included."""
    caplog.set_level(logging.INFO)
    return caplog


@pytest.fixture
def redis_client() -> Redis:
    """In-memory Redis: the unit tests need no real instance.

    Like the worker's client, it does not decode the replies.
    """
    return fakeredis.FakeRedis()


@pytest.fixture
def worker(redis_client: Redis, tmp_path: Path) -> Worker:
    return build_worker(redis_client, tmp_path)
