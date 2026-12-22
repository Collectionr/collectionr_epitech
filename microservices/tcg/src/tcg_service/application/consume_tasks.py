import logging
import threading

from tcg_service.domain.entities.task import Task
from tcg_service.domain.ports.queue import QueuePort, QueueUnavailableError
from tcg_service.domain.ports.task_handler import TaskHandlerPort

logger = logging.getLogger(__name__)

# Pause before trying again when the queue does not answer.
QUEUE_RETRY_DELAY_SECONDS = 2.0


class ConsumeTasksUseCase:
    """Takes the tasks one by one and acknowledges each once it is processed.

    A failing task is logged and left unacknowledged, and the worker carries on.
    A queue outage is waited out.
    """

    def __init__(
        self,
        queue: QueuePort,
        handler: TaskHandlerPort,
        *,
        block_timeout: int,
        retry_delay: float = QUEUE_RETRY_DELAY_SECONDS,
    ) -> None:
        self._queue = queue
        self._handler = handler
        self._block_timeout = block_timeout
        self._retry_delay = retry_delay
        self._stop_requested = threading.Event()

    def stop(self) -> None:
        """Asks the loop to end once the current task is over."""
        self._stop_requested.set()

    def execute(self) -> None:
        group_ready = False
        while not self._stop_requested.is_set():
            try:
                if not group_ready:
                    self._queue.ensure_group()
                    group_ready = True
                task = self._queue.read(self._block_timeout)
                if task is not None:
                    self._process(task)
            except QueueUnavailableError as error:
                logger.warning(
                    "Queue unavailable, retrying",
                    extra={"error_type": type(error.__cause__ or error).__name__},
                )
                # A Redis that lost its data also lost the group.
                group_ready = False
                self._stop_requested.wait(self._retry_delay)

    def _process(self, task: Task) -> None:
        try:
            self._handler.handle(task)
        except Exception:
            logger.exception(
                "Task failed, left unacknowledged", extra={"entry_id": task.entry_id}
            )
            return
        self._queue.ack(task)
        logger.info("Task acknowledged", extra={"entry_id": task.entry_id})
