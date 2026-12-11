"""Entry point of the OCR worker: `python -m app.main`."""

import logging
import signal
import time
from types import FrameType

from pydantic import ValidationError

from app.core.config import get_settings
from app.core.json_logging import configure_logging
from app.core.redis_client import create_redis_client
from app.inference.engine import InferenceEngine, ModelLoadError
from app.inference.factory import create_engine
from app.jobs.consumer import JobConsumer
from app.jobs.events import EventPublisher
from app.jobs.queue import JobQueue
from app.jobs.volume import SharedVolume

logger = logging.getLogger(__name__)

SHUTDOWN_SIGNALS = (signal.SIGINT, signal.SIGTERM)

EXIT_INVALID_CONFIGURATION = 1
EXIT_MODEL_NOT_LOADED = 2
# Level used to report an invalid configuration: LOG_LEVEL may be the faulty variable.
STARTUP_LOG_LEVEL = "info"


def install_signal_handlers(consumer: JobConsumer) -> None:
    """SIGTERM (K3s, Docker) and Ctrl+C end the loop after the current job."""

    def request_shutdown(signum: int, _frame: FrameType | None) -> None:
        logger.info("Shutdown requested", extra={"signal": signal.Signals(signum).name})
        consumer.stop()

    for shutdown_signal in SHUTDOWN_SIGNALS:
        signal.signal(shutdown_signal, request_shutdown)


def invalid_variables(error: ValidationError) -> list[str]:
    """Names of the environment variables that failed validation, never their values."""
    return sorted({str(detail["loc"][0]).upper() for detail in error.errors()})


def load_engine(engine: InferenceEngine) -> bool:
    """Loads the model, once. False if it could not be loaded (reported here)."""
    start = time.perf_counter()
    try:
        engine.load()
    except ModelLoadError as error:
        # The reason is a fixed text of the engine. Of the library error behind it,
        # only the type: its message may quote a path or an address.
        details: dict[str, object] = {"engine": engine.name, "reason": error.reason}
        if error.__cause__ is not None:
            details["cause"] = type(error.__cause__).__name__
        logger.critical("Model could not be loaded", extra=details)
        return False
    except Exception:
        logger.critical(
            "Model could not be loaded", extra={"engine": engine.name}, exc_info=True
        )
        return False
    logger.info(
        "Model loaded",
        extra={
            "engine": engine.name,
            "model_version": engine.model_version,
            "duration_ms": round((time.perf_counter() - start) * 1000),
        },
    )
    return True


def main() -> int:
    # Startup errors are logged without their message: the configuration holds the
    # Redis password, and the libraries quote what they reject.
    try:
        settings = get_settings()
    except ValidationError as error:
        configure_logging(STARTUP_LOG_LEVEL)
        logger.critical(
            "Invalid configuration", extra={"variables": invalid_variables(error)}
        )
        return EXIT_INVALID_CONFIGURATION
    configure_logging(settings.log_level)

    # The model is loaded once, before any job is taken. Without it the worker
    # does not start: it would take jobs it cannot run.
    engine = create_engine(settings)
    if not load_engine(engine):
        return EXIT_MODEL_NOT_LOADED

    try:
        client = create_redis_client(settings)
    except ValueError:
        # redis-py quotes pieces of the URL in this message (a "#" in the password).
        logger.critical("REDIS_URL cannot be parsed")
        return EXIT_INVALID_CONFIGURATION
    consumer = JobConsumer(
        queue=JobQueue(
            client,
            stream=settings.ocr_jobs_stream,
            group=settings.ocr_consumer_group,
            consumer=settings.ocr_consumer_name,
        ),
        events=EventPublisher(
            client,
            stream=settings.ocr_events_stream,
            max_length=settings.ocr_events_max_length,
        ),
        volume=SharedVolume(settings.ocr_shared_dir),
        engine=engine,
        block_timeout=settings.ocr_queue_block_timeout,
        claim_min_idle=settings.ocr_claim_min_idle,
    )
    install_signal_handlers(consumer)
    try:
        consumer.run()
    finally:
        client.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
