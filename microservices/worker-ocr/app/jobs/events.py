from redis import Redis

from app.jobs.contract import PAYLOAD_FIELD
from app.jobs.models import Event


class EventPublisher:
    """Publishes the status events of the jobs on a Redis Stream (contract §3, §5.2).

    The backend reads them with its own consumer group. An event only carries the
    status (and the error): the result of a `done` job is on the shared volume.
    """

    def __init__(self, client: Redis, *, stream: str, max_length: int) -> None:
        self._client = client
        self._stream = stream
        self._max_length = max_length

    def publish(self, event: Event) -> None:
        # Redis OCR is not a store: the oldest events are trimmed off, approximately
        # (exact trimming costs more and brings nothing here).
        self._client.xadd(
            self._stream,
            {PAYLOAD_FIELD: event.to_json()},
            maxlen=self._max_length,
            approximate=True,
        )
