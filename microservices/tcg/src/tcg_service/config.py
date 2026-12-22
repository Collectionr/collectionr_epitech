from enum import StrEnum
from functools import lru_cache
from typing import Literal

from pydantic import Field, SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

# Same values as the backend's LOG_LEVEL (pino): one setting can serve both.
LogLevel = Literal["fatal", "error", "warn", "info", "debug", "trace"]


class Environment(StrEnum):
    DEV = "dev"
    STAGING = "staging"


class Settings(BaseSettings):
    """Service configuration, read from the environment then from `.env`."""

    model_config = SettingsConfigDict(
        env_file=".env", env_file_encoding="utf-8", extra="ignore"
    )

    app_env: Environment = Environment.DEV
    log_level: LogLevel = "info"

    # Same shared database and same variable as the NestJS backend.
    database_url: SecretStr
    database_pool_max: int = Field(default=5, ge=1, le=100)
    database_connect_timeout: int = Field(default=5, ge=1, le=60)  # seconds
    # Business queries (workers' UPSERTs); /health has its own, shorter timeout.
    database_statement_timeout: int = Field(default=30, ge=1, le=600)  # seconds
    health_check_timeout: float = Field(default=3.0, gt=0, le=30)  # seconds

    @field_validator("database_url")
    @classmethod
    def _check_database_scheme(cls, value: SecretStr) -> SecretStr:
        if not value.get_secret_value().startswith(("postgresql://", "postgres://")):
            raise ValueError("DATABASE_URL must start with postgresql://")
        return value


class WorkerSettings(BaseSettings):
    """Workers configuration: Redis TCG only, no database until a task needs one."""

    # hide_input_in_errors: a validation error never quotes the value it rejects
    # (REDIS_URL and its password).
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        hide_input_in_errors=True,
    )

    log_level: LogLevel = "info"

    # Redis TCG: the tasks of the workers. The URL may hold a password.
    redis_url: SecretStr
    redis_connect_timeout: float = Field(default=5.0, gt=0, le=60)  # seconds
    # One blocking read of the queue: an idle worker notices a shutdown within it.
    # The maximum stays under the grace period of K3s (30 s).
    worker_block_timeout: int = Field(default=5, ge=1, le=25)  # seconds

    @field_validator("redis_url")
    @classmethod
    def _check_redis_scheme(cls, value: SecretStr) -> SecretStr:
        if not value.get_secret_value().startswith(("redis://", "rediss://")):
            raise ValueError("REDIS_URL must start with redis:// or rediss://")
        return value


@lru_cache
def get_settings() -> Settings:
    return Settings()
