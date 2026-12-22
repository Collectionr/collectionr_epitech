from typing import Protocol

from tcg_service.domain.entities.task import Task


class TaskHandlerPort(Protocol):
    """Processing of a task. Raising leaves the task unacknowledged."""

    def handle(self, task: Task) -> None: ...
