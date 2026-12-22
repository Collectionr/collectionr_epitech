from typing import Protocol

from tcg_service.domain.entities.task import Task


class QueueUnavailableError(Exception):
    """The queue cannot be reached or refused a command: try again later."""


class QueuePort(Protocol):
    """Tasks of one worker role. Every method may raise `QueueUnavailableError`."""

    def ensure_group(self) -> None:
        """Creates what the workers read from, if it does not exist yet."""
        ...

    def read(self, timeout: int) -> Task | None:
        """Takes the oldest task nobody took yet, waiting up to `timeout` seconds."""
        ...

    def ack(self, task: Task) -> None:
        """Tells the queue the task is over: it is not delivered again."""
        ...
