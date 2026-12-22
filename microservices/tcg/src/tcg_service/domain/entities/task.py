from collections.abc import Mapping
from dataclasses import dataclass
from enum import StrEnum


class WorkerRole(StrEnum):
    """Workers fed by Redis TCG. Each role reads its own stream.

    The orchestrator publishes on the same streams: both sides use these names.
    """

    API = "api"
    SCRAPING = "scraping"

    @property
    def stream(self) -> str:
        return f"tcg:tasks:{self.value}"

    @property
    def consumer_group(self) -> str:
        """Shared by every worker of the role: a task goes to one of them only."""
        return f"tcg-{self.value}-workers"


@dataclass(frozen=True)
class Task:
    """A task handed to a worker and not acknowledged yet.

    `fields` is the stream entry as it was published.
    """

    entry_id: str
    fields: Mapping[str, str]
