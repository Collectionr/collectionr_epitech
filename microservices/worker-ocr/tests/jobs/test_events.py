import json
from datetime import UTC, datetime

import pytest
from redis import Redis

from app.jobs.contract import PAYLOAD_FIELD, SCHEMA_VERSION
from app.jobs.events import EventPublisher
from app.jobs.models import ErrorCode, Event, EventError, EventStatus
from tests.conftest import (
    CONTRACT_EXAMPLES,
    EVENTS_MAX_LENGTH,
    EVENTS_STREAM,
    entries_of,
)

JOB_ID = "a3f8c1d2-4e56-7890-abcd-ef1234567890"


def build_publisher(client: Redis) -> EventPublisher:
    return EventPublisher(client, stream=EVENTS_STREAM, max_length=EVENTS_MAX_LENGTH)


def published(client: Redis) -> list[dict[bytes, bytes]]:
    return entries_of(client, EVENTS_STREAM)


def example(name: str) -> object:
    return json.loads((CONTRACT_EXAMPLES / name).read_text(encoding="utf-8"))


def test_an_event_is_a_single_payload_field_holding_its_json(
    redis_client: Redis,
) -> None:
    event = Event(
        schema_version=SCHEMA_VERSION,
        job_id=JOB_ID,
        attempt=1,
        status=EventStatus.PROCESSING,
        emitted_at=datetime(2026, 11, 15, 10, 0, 1, 200_000, tzinfo=UTC),
    )

    build_publisher(redis_client).publish(event)

    [fields] = published(redis_client)
    assert list(fields) == [PAYLOAD_FIELD.encode()]
    assert json.loads(fields[PAYLOAD_FIELD.encode()]) == example(
        "event-processing.json"
    )


def test_an_error_event_carries_its_code_and_message(redis_client: Redis) -> None:
    event = Event(
        schema_version=SCHEMA_VERSION,
        job_id=JOB_ID,
        attempt=1,
        status=EventStatus.ERROR,
        emitted_at=datetime(2026, 11, 15, 10, 0, 3, 500_000, tzinfo=UTC),
        error=EventError(
            code=ErrorCode.NO_CARD_DETECTED, message="No card found in the image"
        ),
    )

    build_publisher(redis_client).publish(event)

    [fields] = published(redis_client)
    assert json.loads(fields[PAYLOAD_FIELD.encode()]) == example("event-error.json")


def test_events_are_kept_in_the_order_they_were_published(redis_client: Redis) -> None:
    publisher = build_publisher(redis_client)
    statuses = [EventStatus.PROCESSING, EventStatus.DONE]

    for status in statuses:
        publisher.publish(
            Event(
                schema_version=SCHEMA_VERSION,
                job_id=JOB_ID,
                attempt=1,
                status=status,
                emitted_at=datetime.now(UTC),
            )
        )

    assert [
        json.loads(fields[PAYLOAD_FIELD.encode()])["status"]
        for fields in published(redis_client)
    ] == statuses


def test_the_stream_is_bounded(
    redis_client: Redis, monkeypatch: pytest.MonkeyPatch
) -> None:
    options: list[dict[str, object]] = []
    xadd = redis_client.xadd

    def recording_xadd(*arguments: object, **keywords: object) -> object:
        options.append(keywords)
        return xadd(*arguments, **keywords)  # type: ignore[arg-type]

    monkeypatch.setattr(redis_client, "xadd", recording_xadd)

    build_publisher(redis_client).publish(
        Event(
            schema_version=SCHEMA_VERSION,
            job_id=JOB_ID,
            attempt=1,
            status=EventStatus.DONE,
            emitted_at=datetime.now(UTC),
        )
    )

    # Approximate trimming: Redis drops the oldest events once above the limit.
    assert options == [{"maxlen": EVENTS_MAX_LENGTH, "approximate": True}]
    assert redis_client.xlen(EVENTS_STREAM) == 1
