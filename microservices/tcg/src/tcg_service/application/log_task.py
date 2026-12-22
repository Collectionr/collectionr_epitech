import logging

from tcg_service.domain.entities.task import Task

logger = logging.getLogger(__name__)


class LogTaskHandler:
    """Placeholder until the workers have a real processing: the task is only logged.

    Field names only: the content of a task is not for the logs.
    """

    def handle(self, task: Task) -> None:
        logger.info(
            "Task received",
            extra={"entry_id": task.entry_id, "fields": sorted(task.fields)},
        )
