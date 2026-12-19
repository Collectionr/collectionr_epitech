import json
import logging
import signal
import sys
from collections.abc import Callable, Iterator
from pathlib import Path
from types import FrameType

import pytest
from redis import Redis

from app import main as main_module
from app.core.config import Settings, get_settings
from app.inference.engine import ModelLoadError
from app.jobs.consumer import JobConsumer
from tests.conftest import JOBS_STREAM, REDIS_URL, ScriptedEngine, build_worker

SignalHandler = Callable[[int, FrameType | None], None]


@pytest.fixture
def environment(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Iterator[None]:
    monkeypatch.setenv("REDIS_URL", REDIS_URL)
    monkeypatch.setenv("OCR_SHARED_DIR", str(tmp_path))
    monkeypatch.setenv("OCR_QUEUE_BLOCK_TIMEOUT", "7")
    monkeypatch.setenv("OCR_CLAIM_MIN_IDLE", "120")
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
    assert consumer._claim_min_idle == 120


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
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    tmp_path: Path,
) -> Iterator[pytest.CaptureFixture[str]]:
    """Real logging on a captured stdout, restored afterwards; settings not cached."""
    root = logging.getLogger()
    saved_handlers, saved_level = root.handlers[:], root.level
    monkeypatch.delenv("LOG_LEVEL", raising=False)
    monkeypatch.setenv("REDIS_URL", REDIS_URL)
    monkeypatch.setenv("OCR_SHARED_DIR", str(tmp_path))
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


def test_a_shared_directory_that_does_not_exist_stops_the_worker(
    startup_output: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    monkeypatch.setenv("OCR_SHARED_DIR", str(tmp_path / "not-mounted"))

    assert main_module.main() == main_module.EXIT_INVALID_CONFIGURATION

    output = startup_output.readouterr()
    [entry] = [json.loads(line) for line in output.out.splitlines()]
    assert entry["msg"] == "Invalid configuration"
    assert entry["variables"] == ["OCR_SHARED_DIR"]


def test_the_loaded_model_is_logged_with_its_version(
    startup_output: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch,
    redis_client: Redis,
) -> None:
    monkeypatch.setattr(main_module, "create_redis_client", lambda _: redis_client)
    monkeypatch.setattr(main_module, "install_signal_handlers", lambda consumer: None)
    monkeypatch.setattr(JobConsumer, "run", lambda consumer: None)

    assert main_module.main() == 0

    entries = [
        json.loads(line) for line in startup_output.readouterr().out.splitlines()
    ]
    [entry] = [entry for entry in entries if entry["msg"] == "Model loaded"]
    assert entry["engine"] == "stub"
    assert entry["model_version"] == "stub"
    assert entry["duration_ms"] >= 0


def no_redis(_: Settings) -> Redis:
    raise AssertionError("Redis must not be reached without a model")


def test_a_model_that_cannot_be_loaded_stops_the_worker(
    startup_output: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    # The real model on a machine that has none of its libraries.
    monkeypatch.setenv("OCR_MODEL", "qwen")
    monkeypatch.setitem(sys.modules, "torch", None)
    monkeypatch.setattr(main_module, "create_redis_client", no_redis)

    assert main_module.main() == main_module.EXIT_MODEL_NOT_LOADED

    [entry] = [
        json.loads(line) for line in startup_output.readouterr().out.splitlines()
    ]
    assert entry["level"] == "fatal"
    assert entry["msg"] == "Model could not be loaded"
    assert entry["engine"] == "qwen"
    assert entry["reason"] == (
        "Model libraries are not installed (requirements-qwen.txt)"
    )
    assert entry["cause"] == "ModuleNotFoundError"


@pytest.mark.parametrize(
    "failure",
    [
        ModelLoadError("No CUDA device available"),
        RuntimeError("could not read /models/qwen with token hf_s3cr3t"),
    ],
)
def test_a_load_failure_is_logged_without_the_message_of_a_library(
    startup_output: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch,
    failure: Exception,
) -> None:
    engine = ScriptedEngine()

    def fail() -> None:
        raise failure

    monkeypatch.setattr(engine, "load", fail)
    monkeypatch.setattr(main_module, "create_engine", lambda settings: engine)
    monkeypatch.setattr(main_module, "create_redis_client", no_redis)

    assert main_module.main() == main_module.EXIT_MODEL_NOT_LOADED

    output = startup_output.readouterr().out
    [entry] = [json.loads(line) for line in output.splitlines()]
    assert entry["msg"] == "Model could not be loaded"
    assert entry["engine"] == "scripted"
    if isinstance(failure, ModelLoadError):
        # The engine's own reason, and no library error behind it.
        assert entry["reason"] == "No CUDA device available"
        assert "cause" not in entry
    else:
        assert entry["exc_type"] == "RuntimeError"
        assert "s3cr3t" not in output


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
    monkeypatch: pytest.MonkeyPatch, redis_client: Redis, tmp_path: Path
) -> None:
    handlers: dict[int, SignalHandler] = {}
    monkeypatch.setattr(signal, "signal", handlers.__setitem__)
    worker = build_worker(redis_client, tmp_path)
    job = worker.submit()

    main_module.install_signal_handlers(worker.consumer)
    assert set(handlers) == {signal.SIGINT, signal.SIGTERM}
    handlers[signal.SIGTERM](signal.SIGTERM, None)
    worker.consumer.run()

    # Stop was requested before the loop started: the job is left for the next run.
    assert worker.engine.calls == []
    assert worker.published() == []
    assert redis_client.xlen(JOBS_STREAM) == 1
    assert worker.volume.has_image(job)
