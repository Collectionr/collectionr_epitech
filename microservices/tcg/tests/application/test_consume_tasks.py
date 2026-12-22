import logging
from collections.abc import Callable

import pytest

from tcg_service.application.consume_tasks import ConsumeTasksUseCase
from tcg_service.domain.entities.task import Task
from tcg_service.domain.ports.queue import QueueUnavailableError

FIRST = Task("1-0", {"type": "test"})
SECOND = Task("2-0", {"type": "test"})


class FakeQueue:
    """Serves `reads` in order, then asks the loop to stop."""

    def __init__(self, *reads: Task | Exception | None) -> None:
        self.reads = list(reads)
        self.acked: list[Task] = []
        self.groups_created = 0
        self.on_empty: Callable[[], None] = lambda: None

    def ensure_group(self) -> None:
        self.groups_created += 1

    def read(self, timeout: int) -> Task | None:
        if not self.reads:
            self.on_empty()
            return None
        item = self.reads.pop(0)
        if isinstance(item, Exception):
            raise item
        return item

    def ack(self, task: Task) -> None:
        self.acked.append(task)


class FakeHandler:
    def __init__(self, failing: Task | None = None) -> None:
        self.failing = failing
        self.handled: list[Task] = []

    def handle(self, task: Task) -> None:
        self.handled.append(task)
        if task == self.failing:
            raise RuntimeError("boom")


def run(queue: FakeQueue, handler: FakeHandler) -> None:
    consumer = ConsumeTasksUseCase(queue, handler, block_timeout=1, retry_delay=0)
    queue.on_empty = consumer.stop
    consumer.execute()


def test_each_task_is_processed_then_acknowledged() -> None:
    queue, handler = FakeQueue(FIRST, None, SECOND), FakeHandler()

    run(queue, handler)

    assert handler.handled == [FIRST, SECOND]
    assert queue.acked == [FIRST, SECOND]
    assert queue.groups_created == 1


def test_a_failing_task_is_not_acknowledged_and_the_worker_carries_on(
    caplog: pytest.LogCaptureFixture,
) -> None:
    queue, handler = FakeQueue(FIRST, SECOND), FakeHandler(failing=FIRST)

    run(queue, handler)

    assert queue.acked == [SECOND]
    assert "Task failed, left unacknowledged" in caplog.messages


def test_a_queue_outage_is_waited_out_and_the_group_recreated(
    caplog: pytest.LogCaptureFixture,
) -> None:
    queue = FakeQueue(QueueUnavailableError(), FIRST)

    with caplog.at_level(logging.WARNING):
        run(queue, FakeHandler())

    assert queue.acked == [FIRST]
    assert queue.groups_created == 2
    assert "Queue unavailable, retrying" in caplog.messages


def test_a_stopped_consumer_takes_no_task() -> None:
    queue = FakeQueue(FIRST)
    consumer = ConsumeTasksUseCase(queue, FakeHandler(), block_timeout=1)

    consumer.stop()
    consumer.execute()

    assert queue.reads == [FIRST]
