"""Wiring and life cycle shared by every worker."""

import logging
import signal
import socket
from types import FrameType

from pydantic import ValidationError

from tcg_service.application.consume_tasks import ConsumeTasksUseCase
from tcg_service.application.log_task import LogTaskHandler
from tcg_service.config import WorkerSettings
from tcg_service.domain.entities.task import WorkerRole
from tcg_service.infrastructure.logging.json_logging import configure_logging
from tcg_service.infrastructure.queue.redis_streams_queue import (
    RedisStreamsQueue,
    create_redis_client,
)

logger = logging.getLogger(__name__)

SHUTDOWN_SIGNALS = (signal.SIGINT, signal.SIGTERM)

EXIT_INVALID_CONFIGURATION = 1
EXIT_CRASHED = 1
# Level used to report an invalid configuration: LOG_LEVEL may be the faulty variable.
STARTUP_LOG_LEVEL = "info"


def _install_signal_handlers(consumer: ConsumeTasksUseCase) -> None:
    """SIGTERM (K3s, Docker) and Ctrl+C end the loop after the current task."""

    def request_shutdown(signum: int, _frame: FrameType | None) -> None:
        logger.info("Shutdown requested", extra={"signal": signal.Signals(signum).name})
        consumer.stop()

    for shutdown_signal in SHUTDOWN_SIGNALS:
        signal.signal(shutdown_signal, request_shutdown)


def run_worker(role: WorkerRole) -> int:
    """Consumes the tasks of a role until a shutdown signal. Returns the exit code."""
    # Startup errors are logged without their message: the configuration holds the
    # Redis password, and the libraries quote what they reject.
    try:
        settings = WorkerSettings()
    except ValidationError as error:
        configure_logging(STARTUP_LOG_LEVEL)
        variables = sorted({str(e["loc"][0]).upper() for e in error.errors()})
        logger.critical("Invalid configuration", extra={"variables": variables})
        return EXIT_INVALID_CONFIGURATION
    configure_logging(settings.log_level)

    try:
        client = create_redis_client(
            settings.redis_url.get_secret_value(),
            connect_timeout=settings.redis_connect_timeout,
            block_timeout=settings.worker_block_timeout,
        )
    except ValueError:
        logger.critical("REDIS_URL cannot be parsed")
        return EXIT_INVALID_CONFIGURATION

    consumer = ConsumeTasksUseCase(
        RedisStreamsQueue(
            client,
            stream=role.stream,
            group=role.consumer_group,
            # The pod name in K3s.
            consumer=socket.gethostname(),
        ),
        LogTaskHandler(),
        block_timeout=settings.worker_block_timeout,
    )
    _install_signal_handlers(consumer)
    logger.info("Worker started", extra={"role": role.value, "stream": role.stream})
    try:
        consumer.execute()
    except Exception:
        # A JSON line with the type and call stack, never the message: Python's own
        # traceback would print it as plain text.
        logger.critical("Worker crashed", extra={"role": role.value}, exc_info=True)
        return EXIT_CRASHED
    finally:
        client.close()
    logger.info("Worker stopped", extra={"role": role.value})
    return 0
