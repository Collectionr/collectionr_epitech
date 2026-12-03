from redis import Redis
from redis.client import NEVER_DECODE

from app.jobs.keys import PENDING_QUEUE_KEY, PROCESSING_QUEUE_KEY
from app.jobs.models import Job
from app.jobs.replies import as_bytes, as_int


def _raw_command(client: Redis, *args: str | int | bytes) -> object:
    """Runs a Redis command and returns its reply undecoded.

    Messages are read as raw bytes, even on a client that decodes its replies:
    decoding a message that is not UTF-8 would fail inside the Redis command, before
    the worker can drop it, and every following read would fail on it again.
    JobConsumer decodes them itself, and acknowledges an unreadable one with its exact
    bytes (the typed `lrem` only accepts text, hence LREM through here too).
    """
    # redis-py leaves execute_command unannotated; the reply is narrowed by the caller.
    return client.execute_command(*args, **{NEVER_DECODE: True})  # type: ignore[no-untyped-call]


class JobQueue:
    """FIFO queue of OCR jobs on a Redis list (reliable queue pattern).

    The producer pushes at the head, the worker takes from the tail: first in, first
    out. Taking a job moves it to a processing list in the same atomic command, so a
    job still exists in Redis if the worker dies while processing it.

    The processing list is shared: `requeue_interrupted` assumes a single worker.
    """

    def __init__(self, client: Redis) -> None:
        self._client = client

    def enqueue(self, job: Job) -> None:
        """Producer side: adds a job at the end of the queue."""
        self._client.lpush(PENDING_QUEUE_KEY, job.model_dump_json())

    def claim(self, timeout: int) -> bytes | None:
        """Takes the oldest job, waiting up to `timeout` seconds. None if none came.

        The message is returned as stored, undecoded.
        """
        return as_bytes(
            _raw_command(
                self._client,
                "BLMOVE",
                PENDING_QUEUE_KEY,
                PROCESSING_QUEUE_KEY,
                "RIGHT",
                "LEFT",
                timeout,
            )
        )

    def ack(self, message: bytes) -> None:
        """Forgets a claimed job once it is over (`message` as `claim` returned it)."""
        _raw_command(self._client, "LREM", PROCESSING_QUEUE_KEY, 1, message)

    def requeue_interrupted(self) -> int:
        """Puts the jobs a previous run left unfinished back in front of the queue.

        Returns how many jobs were put back. Their order is kept.
        """
        count = 0
        # Most recently claimed first: the oldest one ends up at the very tail.
        while (
            as_bytes(
                _raw_command(
                    self._client,
                    "LMOVE",
                    PROCESSING_QUEUE_KEY,
                    PENDING_QUEUE_KEY,
                    "LEFT",
                    "RIGHT",
                )
            )
            is not None
        ):
            count += 1
        return count

    def pending_count(self) -> int:
        return as_int(self._client.llen(PENDING_QUEUE_KEY))
