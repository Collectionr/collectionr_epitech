import fakeredis
import pytest

from tcg_service.domain.entities.task import Task
from tcg_service.domain.ports.queue import QueueUnavailableError
from tcg_service.infrastructure.queue.redis_streams_queue import (
    REDIS_PROTOCOL,
    RedisStreamsQueue,
    create_redis_client,
)

STREAM = "tcg:tasks:api"
GROUP = "tcg-api-workers"


@pytest.fixture
def client() -> fakeredis.FakeRedis:
    return fakeredis.FakeRedis(protocol=REDIS_PROTOCOL)


def queue_of(client: fakeredis.FakeRedis, consumer: str = "w1") -> RedisStreamsQueue:
    return RedisStreamsQueue(client, stream=STREAM, group=GROUP, consumer=consumer)


def pending(client: fakeredis.FakeRedis) -> object:
    summary = client.xpending(STREAM, GROUP)
    assert isinstance(summary, dict)
    return summary["pending"]


def test_a_task_published_before_the_first_worker_is_read(
    client: fakeredis.FakeRedis,
) -> None:
    client.xadd(STREAM, {"type": "test"})
    queue = queue_of(client)
    queue.ensure_group()

    task = queue.read(1)

    assert task is not None
    assert task.fields == {"type": "test"}
    assert pending(client) == 1


def test_ack_clears_the_pending_entry_and_removes_it(
    client: fakeredis.FakeRedis,
) -> None:
    client.xadd(STREAM, {"type": "test"})
    queue = queue_of(client)
    queue.ensure_group()
    task = queue.read(1)
    assert task is not None

    queue.ack(task)

    assert pending(client) == 0
    assert client.xlen(STREAM) == 0


def test_a_task_goes_to_one_worker_of_the_group(client: fakeredis.FakeRedis) -> None:
    client.xadd(STREAM, {"type": "test"})
    first, second = queue_of(client, "w1"), queue_of(client, "w2")
    first.ensure_group()
    second.ensure_group()  # already exists: not an error

    assert first.read(1) is not None
    assert second.read(1) is None


def test_an_entry_that_is_not_utf8_is_still_delivered(
    client: fakeredis.FakeRedis,
) -> None:
    client.xadd(STREAM, {"type": b"\xff"})
    queue = queue_of(client)
    queue.ensure_group()

    task = queue.read(1)

    assert task is not None
    assert task.fields == {"type": "�"}


def test_reading_without_the_group_is_reported_as_unavailable(
    client: fakeredis.FakeRedis,
) -> None:
    with pytest.raises(QueueUnavailableError):
        queue_of(client).read(1)


def test_a_redis_that_does_not_answer_is_reported_as_unavailable() -> None:
    server = fakeredis.FakeServer()
    server.connected = False
    queue = queue_of(fakeredis.FakeRedis(server=server))

    with pytest.raises(QueueUnavailableError):
        queue.ensure_group()
    with pytest.raises(QueueUnavailableError):
        queue.ack(Task("1-0", {}))


def test_another_group_creation_error_is_not_swallowed(
    client: fakeredis.FakeRedis,
) -> None:
    client.set(STREAM, "not a stream")

    with pytest.raises(QueueUnavailableError):
        queue_of(client).ensure_group()


def test_an_unexpected_reply_is_refused(
    client: fakeredis.FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(client, "xreadgroup", lambda *_, **__: ["unexpected"])

    with pytest.raises(TypeError):
        queue_of(client).read(1)


def test_the_socket_outlives_a_blocking_read() -> None:
    client = create_redis_client(
        "redis://:pwd@redis.invalid:6379/0", connect_timeout=2, block_timeout=5
    )

    options = client.connection_pool.connection_kwargs
    assert options["socket_timeout"] == 10
    assert options["socket_connect_timeout"] == 2
    assert options["decode_responses"] is False
