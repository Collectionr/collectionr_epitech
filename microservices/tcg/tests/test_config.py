import pytest
from pydantic import ValidationError

from tcg_service.config import Environment, Settings, WorkerSettings

URL = "postgresql://user:secret@localhost:5432/db"


def build(**overrides: object) -> Settings:
    return Settings(_env_file=None, **{"database_url": URL, **overrides})  # type: ignore[arg-type]


def test_defaults() -> None:
    settings = build()
    assert settings.app_env is Environment.DEV
    assert settings.database_pool_max == 5
    assert settings.database_connect_timeout == 5
    assert settings.database_statement_timeout == 30
    assert settings.health_check_timeout == 3.0


def test_reads_environment_variables(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("APP_ENV", "staging")
    monkeypatch.setenv("DATABASE_URL", URL)
    monkeypatch.setenv("DATABASE_POOL_MAX", "10")
    settings = Settings(_env_file=None)
    assert settings.app_env is Environment.STAGING
    assert settings.database_pool_max == 10


@pytest.mark.parametrize("level", ["fatal", "error", "warn", "info", "debug", "trace"])
def test_log_level_accepts_the_backend_values(level: str) -> None:
    assert build(log_level=level).log_level == level


def test_database_url_is_required(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("DATABASE_URL", raising=False)
    with pytest.raises(ValidationError):
        Settings(_env_file=None)


@pytest.mark.parametrize(
    "overrides",
    [
        {"app_env": "production"},
        {"log_level": "warning"},
        {"database_url": "mysql://u:p@h/db"},
        {"database_pool_max": 0},
        {"database_statement_timeout": 0},
        {"health_check_timeout": 0},
    ],
)
def test_invalid_values_are_rejected(overrides: dict[str, object]) -> None:
    with pytest.raises(ValidationError):
        build(**overrides)


def test_database_url_is_masked() -> None:
    settings = build()
    assert "secret" not in repr(settings)
    assert "secret" not in str(settings)


def test_worker_defaults() -> None:
    settings = WorkerSettings(_env_file=None, redis_url="redis://localhost:6379/0")
    assert settings.log_level == "info"
    assert settings.redis_connect_timeout == 5
    assert settings.worker_block_timeout == 5


def test_worker_block_timeout_stays_under_the_grace_period() -> None:
    with pytest.raises(ValidationError):
        WorkerSettings(
            _env_file=None,
            redis_url="redis://localhost:6379/0",
            worker_block_timeout=26,
        )


def test_worker_rejects_another_scheme_without_quoting_the_url() -> None:
    with pytest.raises(ValidationError) as error:
        WorkerSettings(_env_file=None, redis_url="http://:s3cr3t@localhost:6379")
    assert "s3cr3t" not in str(error.value)
