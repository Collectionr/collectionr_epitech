import socket
import tempfile
from pathlib import Path

import pytest
from pydantic import ValidationError

from app.core.config import Settings
from tests.conftest import REDIS_URL, build_settings


def invalid_settings(error: ValidationError) -> set[str]:
    return {str(detail["loc"][0]) for detail in error.errors()}


def test_defaults() -> None:
    settings = build_settings()
    assert settings.log_level == "info"
    assert settings.redis_connect_timeout == 5.0
    assert settings.ocr_shared_dir == Path(tempfile.gettempdir())
    assert settings.ocr_model == "stub"
    assert settings.ocr_stub_delay == 0.0
    assert settings.ocr_qwen_model == "Qwen/Qwen2.5-VL-7B-Instruct"
    assert settings.ocr_jobs_stream == "ocr:jobs"
    assert settings.ocr_events_stream == "ocr:events"
    assert settings.ocr_consumer_group == "ocr-workers"
    assert settings.ocr_consumer_name == socket.gethostname()
    assert settings.ocr_queue_block_timeout == 5
    assert settings.ocr_claim_min_idle == 20
    assert settings.ocr_events_max_length == 10_000


def test_reads_environment_variables(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("REDIS_URL", "rediss://redis-ocr:6379/1")
    monkeypatch.setenv("OCR_SHARED_DIR", str(tmp_path))
    monkeypatch.setenv("OCR_STUB_DELAY", "1.5")
    monkeypatch.setenv("OCR_MODEL", "qwen")
    monkeypatch.setenv("OCR_QWEN_MODEL", " /models/qwen2.5-vl-7b ")
    monkeypatch.setenv("OCR_JOBS_STREAM", "ocr:jobs:test")
    monkeypatch.setenv("OCR_CONSUMER_NAME", "worker-ocr-0")
    monkeypatch.setenv("OCR_CLAIM_MIN_IDLE", "120")
    settings = Settings(_env_file=None)
    assert settings.redis_url.get_secret_value() == "rediss://redis-ocr:6379/1"
    assert settings.ocr_shared_dir == tmp_path
    assert settings.ocr_stub_delay == 1.5
    assert settings.ocr_model == "qwen"
    assert settings.ocr_qwen_model == "/models/qwen2.5-vl-7b"
    assert settings.ocr_jobs_stream == "ocr:jobs:test"
    assert settings.ocr_consumer_name == "worker-ocr-0"
    assert settings.ocr_claim_min_idle == 120


@pytest.mark.parametrize("level", ["fatal", "error", "warn", "info", "debug", "trace"])
def test_log_level_accepts_the_backend_values(level: str) -> None:
    assert build_settings(log_level=level).log_level == level


@pytest.mark.parametrize(
    ("variable", "setting"),
    [("REDIS_URL", "redis_url"), ("OCR_SHARED_DIR", "ocr_shared_dir")],
)
def test_settings_without_a_safe_default_are_required(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, variable: str, setting: str
) -> None:
    monkeypatch.setenv("REDIS_URL", REDIS_URL)
    monkeypatch.setenv("OCR_SHARED_DIR", str(tmp_path))
    monkeypatch.delenv(variable)

    with pytest.raises(ValidationError) as error:
        Settings(_env_file=None)

    assert invalid_settings(error.value) == {setting}


def test_the_shared_directory_must_exist(tmp_path: Path) -> None:
    with pytest.raises(ValidationError) as error:
        build_settings(ocr_shared_dir=tmp_path / "missing")

    assert invalid_settings(error.value) == {"ocr_shared_dir"}


def test_the_shared_directory_cannot_be_a_file(tmp_path: Path) -> None:
    file = tmp_path / "file"
    file.write_bytes(b"")

    with pytest.raises(ValidationError) as error:
        build_settings(ocr_shared_dir=file)

    assert invalid_settings(error.value) == {"ocr_shared_dir"}


@pytest.mark.parametrize(
    "overrides",
    [
        {"log_level": "warning"},
        {"redis_url": "http://localhost:6379"},
        {"redis_connect_timeout": 0},
        {"ocr_model": "unknown"},
        {"ocr_stub_delay": -1},
        {"ocr_qwen_model": ""},
        {"ocr_qwen_model": "   "},
        {"ocr_qwen_model": "x" * 261},
        {"ocr_jobs_stream": ""},
        {"ocr_events_stream": ""},
        {"ocr_consumer_group": ""},
        {"ocr_consumer_name": ""},
        {"ocr_consumer_name": "x" * 129},
        {"ocr_queue_block_timeout": 0},
        {"ocr_claim_min_idle": 0},
        {"ocr_events_max_length": 99},
    ],
)
def test_invalid_values_are_rejected(overrides: dict[str, object]) -> None:
    with pytest.raises(ValidationError) as error:
        build_settings(**overrides)

    assert invalid_settings(error.value) == set(overrides)


def test_settings_of_the_previous_exchange_format_are_ignored(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Still present in an older `.env`: they must not prevent the worker from starting.
    monkeypatch.setenv("OCR_RESULT_TTL", "3600")
    monkeypatch.setenv("OCR_JOB_MAX_ATTEMPTS", "3")
    monkeypatch.setenv("REDIS_URL", REDIS_URL)
    monkeypatch.setenv("OCR_SHARED_DIR", str(tmp_path))

    assert Settings(_env_file=None).ocr_shared_dir == tmp_path


@pytest.mark.parametrize(
    "url",
    [
        "Redis://:s3cr3t-pwd@localhost:6379/0",
        " redis://:s3cr3t-pwd@localhost:6379/0",
        "http://:s3cr3t-pwd@localhost:6379/0",
    ],
)
def test_a_rejected_redis_url_is_never_quoted_in_the_error(url: str) -> None:
    with pytest.raises(ValidationError) as error:
        build_settings(redis_url=url)

    assert "s3cr3t-pwd" not in str(error.value)


def test_redis_url_is_masked() -> None:
    settings = build_settings()
    assert "secret" in REDIS_URL
    assert "secret" not in repr(settings)
    assert "secret" not in str(settings)
