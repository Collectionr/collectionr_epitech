from collections.abc import Iterator
from contextlib import contextmanager

from redis import Redis
from redis.exceptions import RedisError, ResponseError

from tcg_service.domain.entities.task import Task
from tcg_service.domain.ports.queue import QueueUnavailableError

# A blocking read waits on the server: the socket must outlive it, otherwise every
# idle read would end in a client-side timeout.
SOCKET_TIMEOUT_MARGIN_SECONDS = 5.0
# RESP2: the shape of the XREADGROUP reply parsed below.
REDIS_PROTOCOL = 2

# Start of a stream, and the id a consumer uses to read what nobody took yet.
_FIRST_ID = "0"
_NEW_ENTRIES = ">"
_GROUP_EXISTS_PREFIX = "BUSYGROUP"


def create_redis_client(
    url: str, *, connect_timeout: float, block_timeout: int
) -> Redis:
    """Builds the Redis TCG client. No connection is opened before the first command.

    Replies are not decoded: an entry that is not UTF-8 would make every read fail
    inside the Redis command.
    """
    return Redis.from_url(
        url,
        decode_responses=False,
        protocol=REDIS_PROTOCOL,
        socket_connect_timeout=connect_timeout,
        socket_timeout=block_timeout + SOCKET_TIMEOUT_MARGIN_SECONDS,
    )


@contextmanager
def _translated_errors() -> Iterator[None]:
    """Redis errors become the port's error: the use case knows nothing of Redis."""
    try:
        yield
    except RedisError as error:
        raise QueueUnavailableError from error


def _decode(value: bytes) -> str:
    return value.decode("utf-8", errors="replace")


def _to_task(reply: object) -> Task | None:
    # XREADGROUP on one stream: [[stream, [(id, {field: value})]]], or nothing when
    # the blocking time ran out.
    if not reply:
        return None
    match reply:
        case [[_, [(bytes() as entry_id, dict() as fields)]]]:
            return Task(
                entry_id=_decode(entry_id),
                fields={_decode(k): _decode(v) for k, v in fields.items()},
            )
    raise TypeError("Unexpected Redis reply to XREADGROUP")


class RedisStreamsQueue:
    """`QueuePort` on a Redis Stream read through a consumer group.

    A task taken by a worker stays "pending" in Redis until that worker acknowledges
    it: if the worker dies meanwhile, the task is not lost.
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

        The group starts at the beginning of the stream: tasks published before the
        first worker started are not skipped.
        """
        with _translated_errors():
            try:
                self._client.xgroup_create(
                    self._stream, self._group, id=_FIRST_ID, mkstream=True
                )
            except ResponseError as error:
                if not str(error).startswith(_GROUP_EXISTS_PREFIX):
                    raise

    def read(self, timeout: int) -> Task | None:
        with _translated_errors():
            reply = self._client.xreadgroup(
                self._group,
                self._consumer,
                {self._stream: _NEW_ENTRIES},
                count=1,
                block=timeout * 1000,
            )
        return _to_task(reply)

    def ack(self, task: Task) -> None:
        """Acknowledges the task and removes its entry from the stream.

        A stream keeps an acknowledged entry: without the removal it would grow
        forever. Both in one transaction. Removing is right as long as a single
        group reads the stream.
        """
        with _translated_errors(), self._client.pipeline(transaction=True) as pipe:
            pipe.xack(self._stream, self._group, task.entry_id)
            pipe.xdel(self._stream, task.entry_id)
            pipe.execute()
