import socket
from functools import lru_cache
from typing import Annotated, Literal

from pydantic import (
    DirectoryPath,
    Field,
    SecretStr,
    StringConstraints,
    field_validator,
)
from pydantic_settings import BaseSettings, SettingsConfigDict

REDIS_URL_SCHEMES = ("redis://", "rediss://")

# Name of a Redis stream, of a consumer group or of a consumer.
RedisName = Annotated[str, StringConstraints(min_length=1, max_length=128)]
# Hugging Face id of a model (`Qwen/Qwen2.5-VL-7B-Instruct`) or path of its folder.
ModelLocation = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=260)
]


class Settings(BaseSettings):
    """Worker configuration, read from the environment then from `.env`."""

    # hide_input_in_errors: a validation error never quotes the value it rejects.
    # SecretStr alone is not enough, Pydantic copies the raw input (REDIS_URL and
    # its password) into its error message.
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        hide_input_in_errors=True,
    )

    # Same values as the backend's LOG_LEVEL (pino): one setting can serve both.
    log_level: Literal["fatal", "error", "warn", "info", "debug", "trace"] = "info"

    # Redis OCR: the jobs and their status events. The URL may hold a password.
    redis_url: SecretStr
    redis_connect_timeout: float = Field(default=5.0, gt=0, le=60)  # seconds

    # Root of the volume shared with the backend (it holds jobs/<job_id>/...). The
    # directory must exist: the worker reads the images and writes the results there.
    ocr_shared_dir: DirectoryPath

    # Inference engine loaded at startup. "stub" is the fake engine: no model, no
    # GPU, the same sample card for every job. "qwen" is the real model: it needs a
    # GPU and the libraries of requirements-qwen.txt.
    ocr_model: Literal["stub", "qwen"] = "stub"
    ocr_stub_delay: float = Field(default=0.0, ge=0, le=60)  # seconds
    # "qwen" only: the model to load. The default is the one that was evaluated.
    ocr_qwen_model: ModelLocation = "Qwen/Qwen2.5-VL-7B-Instruct"

    # Stream names: the contract gives them as examples still to be confirmed, hence
    # configuration and not constants. They must match the backend's.
    ocr_jobs_stream: RedisName = "ocr:jobs"
    ocr_events_stream: RedisName = "ocr:events"
    # Consumer group shared by every OCR worker: a job goes to one of them only.
    ocr_consumer_group: RedisName = "ocr-workers"
    # Name of this worker in the group, unique per worker. The host name is the pod
    # name in K3s, and survives a restart of the container.
    ocr_consumer_name: RedisName = Field(default_factory=socket.gethostname)

    # One blocking read of the queue: an idle worker notices a shutdown within it.
    ocr_queue_block_timeout: int = Field(default=5, ge=1, le=60)  # seconds
    # A job left unacknowledged this long belongs to a dead worker and is taken over.
    # Keep it above the longest inference, or a slow job would be run twice, and
    # below the deadline the backend gives a job (30 s), or it is taken over too late.
    ocr_claim_min_idle: int = Field(default=20, ge=1, le=3600)  # seconds
    # Number of status events kept in the events stream (older ones are trimmed).
    ocr_events_max_length: int = Field(default=10_000, ge=100, le=1_000_000)

    @field_validator("redis_url")
    @classmethod
    def _check_redis_scheme(cls, value: SecretStr) -> SecretStr:
        if not value.get_secret_value().startswith(REDIS_URL_SCHEMES):
            raise ValueError("REDIS_URL must start with redis:// or rediss://")
        return value


@lru_cache
def get_settings() -> Settings:
    return Settings()
