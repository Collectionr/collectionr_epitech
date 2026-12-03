import json
import logging
import signal
from collections.abc import Callable, Iterator
from types import FrameType

import pytest
from redis import Redis

from app import main as main_module
from app.core.config import Settings, get_settings
from app.jobs.consumer import JobConsumer
from app.jobs.models import JobStatus
from tests.conftest import REDIS_URL, ScriptedEngine, build_consumer

SignalHandler = Callable[[int, FrameType | None], None]


@pytest.fixture
def environment(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    monkeypatch.setenv("REDIS_URL", REDIS_URL)
    monkeypatch.setenv("OCR_QUEUE_BLOCK_TIMEOUT", "7")
    monkeypatch.setenv("OCR_JOB_MAX_ATTEMPTS", "4")
    get_settings.cache_clear()
    yield
    get_settings.cache_clear()


def test_main_runs_the_consumer_then_closes_redis(
    environment: None, monkeypatch: pytest.MonkeyPatch, redis_client: Redis
) -> None:
    events: list[str] = []
    consumers: list[JobConsumer] = []

    def fake_client(settings: Settings) -> Redis:
        assert settings.redis_url.get_secret_value() == REDIS_URL
        return redis_client

    def fake_run(consumer: JobConsumer) -> None:
        consumers.append(consumer)
        events.append("run")

    monkeypatch.setattr(main_module, "create_redis_client", fake_client)
    monkeypatch.setattr(main_module, "configure_logging", lambda level: None)
    monkeypatch.setattr(
        main_module,
        "install_signal_handlers",
        lambda consumer: events.append("signals"),
    )
    monkeypatch.setattr(JobConsumer, "run", fake_run)
    monkeypatch.setattr(redis_client, "close", lambda: events.append("close"))

    assert main_module.main() == 0

    assert events == ["signals", "run", "close"]
    [consumer] = consumers
    assert consumer._engine.name == "stub"
    assert consumer._block_timeout == 7
    assert consumer._max_attempts == 4


def test_redis_is_closed_even_if_the_consumer_crashes(
    environment: None, monkeypatch: pytest.MonkeyPatch, redis_client: Redis
) -> None:
    closed: list[bool] = []

    def crash(consumer: JobConsumer) -> None:
        raise RuntimeError("boom")

    monkeypatch.setattr(main_module, "create_redis_client", lambda _: redis_client)
    monkeypatch.setattr(main_module, "configure_logging", lambda level: None)
    monkeypatch.setattr(main_module, "install_signal_handlers", lambda consumer: None)
    monkeypatch.setattr(JobConsumer, "run", crash)
    monkeypatch.setattr(redis_client, "close", lambda: closed.append(True))

    with pytest.raises(RuntimeError):
        main_module.main()

    assert closed == [True]


@pytest.fixture
def startup_output(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> Iterator[pytest.CaptureFixture[str]]:
    """Real logging on a captured stdout, restored afterwards; settings not cached."""
    root = logging.getLogger()
    saved_handlers, saved_level = root.handlers[:], root.level
    monkeypatch.delenv("LOG_LEVEL", raising=False)
    get_settings.cache_clear()
    yield capsys
    get_settings.cache_clear()
    root.handlers[:] = saved_handlers
    root.setLevel(saved_level)


@pytest.mark.parametrize(
    "url",
    [
        "Redis://:s3cr3t-pwd@localhost:6379/0",
        " redis://:s3cr3t-pwd@localhost:6379/0",
        "http://:s3cr3t-pwd@localhost:6379/0",
    ],
)
def test_an_invalid_configuration_stops_without_leaking_the_password(
    startup_output: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch,
    url: str,
) -> None:
    monkeypatch.setenv("REDIS_URL", url)

    assert main_module.main() == main_module.EXIT_INVALID_CONFIGURATION

    output = startup_output.readouterr()
    [entry] = [json.loads(line) for line in output.out.splitlines()]
    assert entry["msg"] == "Invalid configuration"
    assert entry["variables"] == ["REDIS_URL"]
    assert "s3cr3t" not in output.out + output.err


def test_an_unparsable_redis_url_stops_without_leaking_the_password(
    startup_output: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    # A "#" in a password that is not percent-encoded ends the URL early: redis-py
    # then quotes what it took for the port, the start of the password.
    monkeypatch.setenv("REDIS_URL", "redis://:s3c#r3t-pwd@localhost:6379/0")

    assert main_module.main() == main_module.EXIT_INVALID_CONFIGURATION

    output = startup_output.readouterr()
    assert "REDIS_URL cannot be parsed" in output.out
    assert "s3c" not in output.out + output.err


def test_shutdown_signals_stop_the_consumer(
    monkeypatch: pytest.MonkeyPatch, redis_client: Redis
) -> None:
    handlers: dict[int, SignalHandler] = {}
    monkeypatch.setattr(signal, "signal", handlers.__setitem__)
    engine = ScriptedEngine()
    consumer, queue, store = build_consumer(redis_client, engine)
    store.set_status("card-1", JobStatus.PENDING)
    redis_client.lpush(
        "queue:ocr:pending", '{"job_id": "card-1", "image_path": "card-1.jpg"}'
    )

    main_module.install_signal_handlers(consumer)
    assert set(handlers) == {signal.SIGINT, signal.SIGTERM}
    handlers[signal.SIGTERM](signal.SIGTERM, None)
    consumer.run()

    # Stop was requested before the loop started: the job is left for the next run.
    assert engine.calls == []
    assert queue.pending_count() == 1
