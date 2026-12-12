from dataclasses import dataclass

from redis import Redis
from redis.exceptions import ResponseError

from app.jobs.contract import PAYLOAD_FIELD
from app.jobs.models import Job
from app.jobs.replies import (
    StreamEntry,
    as_claimed_entries,
    as_int,
    as_read_entries,
)

# Reads of the jobs left unacknowledged go through them by pages of this size.
RECOVERY_PAGE_SIZE = 10

_PAYLOAD_FIELD = PAYLOAD_FIELD.encode()
# Start of a stream, and the id a consumer uses to read what nobody took yet.
_FIRST_ID = "0"
_NEW_ENTRIES = ">"
_GROUP_EXISTS_PREFIX = "BUSYGROUP"


@dataclass(frozen=True)
class Delivery:
    """A job handed to this worker and not acknowledged yet."""

    entry_id: bytes
    # The JSON message, undecoded. None when the entry has no `payload` field, or was
    # deleted from the stream before being acknowledged.
    payload: bytes | None


class JobQueue:
    """Queue of OCR jobs on a Redis Stream read through a consumer group (contract §3).

    The backend appends, the workers take the oldest entry first. A job taken by a
    worker stays "pending" in Redis until that worker acknowledges it: if the worker
    dies meanwhile, the job is not lost and can be taken over. The group hands each
    job to a single worker, so several workers can share the stream.
    """

    def __init__(
        self, client: Redis, *, stream: str, group: str, consumer: str
    ) -> None:
        self._client = client
        self._stream = stream
        self._group = group
        self._consumer = consumer

    def ensure_group(self) -> None:
        """Creates the consumer group, and the stream, if they do not exist yet.

        The group starts at the beginning of the stream: jobs queued before the very
        first worker started are not skipped.
        """
        try:
            self._client.xgroup_create(
                self._stream, self._group, id=_FIRST_ID, mkstream=True
            )
        except ResponseError as error:
            if not str(error).startswith(_GROUP_EXISTS_PREFIX):
                raise

    def enqueue(self, job: Job) -> None:
        """Producer side (the backend, the test script): appends a job."""
        self._client.xadd(self._stream, {PAYLOAD_FIELD: job.model_dump_json()})

    def claim(self, timeout: int) -> Delivery | None:
        """Takes the oldest job nobody took yet, waiting up to `timeout` seconds."""
        return self._claim_new(block_milliseconds=timeout * 1000)

    def _claim_new(self, block_milliseconds: int | None) -> Delivery | None:
        # None does not wait at all; 0 would wait forever.
        entries = as_read_entries(
            self._client.xreadgroup(
                self._group,
                self._consumer,
                {self._stream: _NEW_ENTRIES},
                count=1,
                block=block_milliseconds,
            )
        )
        return _delivery(entries[0]) if entries else None

    def claim_unfinished(self) -> list[Delivery]:
        """Jobs this worker took and never acknowledged: it stopped in the middle.

        Oldest first. Only finds them if the worker kept its consumer name.
        """
        deliveries: list[Delivery] = []
        start = _FIRST_ID
        while True:
            # With an explicit id, XREADGROUP lists this consumer's own pending
            # entries after it, instead of taking new ones.
            page = as_read_entries(
                self._client.xreadgroup(
                    self._group,
                    self._consumer,
                    {self._stream: start},
                    count=RECOVERY_PAGE_SIZE,
                )
            )
            if not page:
                return deliveries
            deliveries.extend(_delivery(entry) for entry in page)
            start = page[-1][0].decode("ascii")

    def claim_abandoned(self, min_idle: int) -> list[Delivery]:
        """Takes over jobs left unacknowledged for `min_idle` seconds by any worker.

        Their worker is considered dead. At most one page per call: the next call
        continues with the following ones.
        """
        return [
            _delivery(entry)
            for entry in as_claimed_entries(
                self._client.xautoclaim(
                    self._stream,
                    self._group,
                    self._consumer,
                    min_idle_time=min_idle * 1000,
                    start_id=_FIRST_ID,
                    count=RECOVERY_PAGE_SIZE,
                )
            )
        ]

    def ack(self, delivery: Delivery) -> None:
        """Tells Redis the job is over: it is not delivered again and leaves the stream.

        A stream keeps an acknowledged entry: without the removal, the jobs stream
        would grow forever. Both in one transaction, so that no acknowledged entry is
        left behind. Removing is right as long as a single group reads the stream.
        """
        with self._client.pipeline(transaction=True) as transaction:
            transaction.xack(self._stream, self._group, delivery.entry_id)
            transaction.xdel(self._stream, delivery.entry_id)
            transaction.execute()

    def unacknowledged_count(self) -> int:
        """Jobs taken by a worker of the group and not acknowledged yet."""
        summary = self._client.xpending(self._stream, self._group)
        if not isinstance(summary, dict):
            raise TypeError("Unexpected Redis reply: a pending summary was expected")
        return as_int(summary.get("pending"))


def _delivery(entry: StreamEntry) -> Delivery:
    entry_id, fields = entry
    return Delivery(entry_id, None if fields is None else fields.get(_PAYLOAD_FIELD))
