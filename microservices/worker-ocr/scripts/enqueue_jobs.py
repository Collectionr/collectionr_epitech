"""Manual test of the worker, without any backend: pushes jobs and follows them.

    python -m scripts.enqueue_jobs --count 5 --failures 1

Plays the backend's part of the contract
(docs/AI/workflow/contrat-backend-worker-ocr.md): writes each image in the shared
volume, appends the job to the jobs stream, follows the status events, then reads
each result file and deletes the job's folder.
Exit code: 0 if every job ended as expected, in FIFO order and with its image
deleted by the worker (kept after a failure the backend may retry), 1 otherwise,
2 if Redis is unreachable.
"""

import argparse
import shutil
import sys
import time
import uuid
from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path

from pydantic import ValidationError
from redis import Redis
from redis.exceptions import RedisError

from app.core.config import get_settings
from app.core.redis_client import create_redis_client
from app.inference.stub_engine import FAILURE_MARKER
from app.jobs.contract import (
    IMAGE_BASENAME,
    JOBS_DIRECTORY,
    PAYLOAD_FIELD,
    SCHEMA_VERSION,
)
from app.jobs.models import (
    RETRYABLE_ERROR_CODES,
    Event,
    EventStatus,
    Job,
    ResultFile,
)
from app.jobs.queue import JobQueue
from app.jobs.replies import as_entries, as_read_entries
from app.jobs.volume import SharedVolume

POLL_INTERVAL_SECONDS = 0.2
DEFAULT_JOB_COUNT = 3
DEFAULT_TIMEOUT_SECONDS = 30.0
EVENTS_PAGE_SIZE = 100
FINAL_STATUSES = frozenset({EventStatus.DONE, EventStatus.ERROR})

# Not a real picture: the fake engine only looks for a failure marker at its start.
SAMPLE_IMAGE = b"not a real image: the stub engine does not decode it"
IMAGE_MIME_TYPE = "image/jpeg"
IMAGE_EXTENSION = "jpg"

EXIT_OK = 0
EXIT_UNEXPECTED_OUTCOME = 1
EXIT_REDIS_UNREACHABLE = 2

_PAYLOAD_FIELD = PAYLOAD_FIELD.encode()
_STREAM_START = "0-0"


@dataclass
class Tracking:
    """What the events told about the pushed jobs."""

    statuses: dict[str, EventStatus | None]
    events: dict[str, Event] = field(default_factory=dict)
    # Job ids in the order the worker started them.
    started: list[str] = field(default_factory=list)


def parse_arguments(argv: Sequence[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument(
        "--count", type=int, default=DEFAULT_JOB_COUNT, help="number of jobs to push"
    )
    parser.add_argument(
        "--failures",
        type=int,
        default=0,
        help="how many of them (the first ones) simulate an inference failure",
    )
    parser.add_argument(
        "--timeout",
        type=float,
        default=DEFAULT_TIMEOUT_SECONDS,
        help="deadline of the jobs, and seconds to wait for the worker",
    )
    parser.add_argument(
        "--no-wait", action="store_true", help="push the jobs and exit immediately"
    )
    arguments = parser.parse_args(argv)
    if arguments.count < 1 or not 0 <= arguments.failures <= arguments.count:
        parser.error("--count must be >= 1 and --failures between 0 and --count")
    if arguments.timeout <= 0:
        parser.error("--timeout must be greater than 0")
    return arguments


def build_jobs(count: int, timeout: float) -> list[Job]:
    """Jobs as the backend builds them: a new id each, one shared deadline."""
    submitted_at = datetime.now(UTC)
    jobs = []
    for _ in range(count):
        job_id = str(uuid.uuid4())
        jobs.append(
            Job(
                schema_version=SCHEMA_VERSION,
                job_id=job_id,
                image_path=(
                    f"{JOBS_DIRECTORY}/{job_id}/{IMAGE_BASENAME}.{IMAGE_EXTENSION}"
                ),
                image_mime_type=IMAGE_MIME_TYPE,
                attempt=1,
                submitted_at=submitted_at,
                expires_at=submitted_at + timedelta(seconds=timeout),
            )
        )
    return jobs


def last_event_id(client: Redis, events_stream: str) -> str:
    """Id of the newest event already in the stream: the follow-up starts after it."""
    newest = as_entries(client.xrevrange(events_stream, count=1))
    return newest[0][0].decode("ascii") if newest else _STREAM_START


def push(
    jobs: Sequence[Job], failures: int, queue: JobQueue, volume: SharedVolume
) -> None:
    for number, job in enumerate(jobs, start=1):
        # Image first: the worker may take the job as soon as it is in the stream.
        image = volume.image_file(job)
        image.parent.mkdir(parents=True, exist_ok=True)
        image.write_bytes(FAILURE_MARKER if number <= failures else SAMPLE_IMAGE)
        queue.enqueue(job)
        print(f"queued      job {number}/{len(jobs)}  {job.job_id}")


def read_events(
    client: Redis, events_stream: str, after: str
) -> tuple[list[Event], str]:
    """Events published after the entry `after`, with the id of the last one read."""
    entries = as_read_entries(
        client.xread({events_stream: after}, count=EVENTS_PAGE_SIZE)
    )
    events = []
    for entry_id, fields in entries:
        after = entry_id.decode("ascii")
        try:
            events.append(Event.model_validate_json((fields or {})[_PAYLOAD_FIELD]))
        except (KeyError, ValidationError):
            print(f"invalid event ignored  {after}", file=sys.stderr)
    return events, after


def follow(
    jobs: Sequence[Job], client: Redis, events_stream: str, after: str, timeout: float
) -> Tracking:
    """Prints every status change until all jobs are over or the timeout expires."""
    numbers = {job.job_id: number for number, job in enumerate(jobs, start=1)}
    tracking = Tracking(statuses=dict.fromkeys(numbers))
    deadline = time.monotonic() + timeout
    while True:
        events, after = read_events(client, events_stream, after)
        for event in events:
            if event.job_id not in numbers:
                continue
            tracking.statuses[event.job_id] = event.status
            tracking.events[event.job_id] = event
            if event.status is EventStatus.PROCESSING:
                tracking.started.append(event.job_id)
            print(
                f"{event.status:<11} job {numbers[event.job_id]}/{len(jobs)}"
                f"  {event.job_id}"
            )
        if all(status in FINAL_STATUSES for status in tracking.statuses.values()):
            break
        if time.monotonic() >= deadline:
            break
        time.sleep(POLL_INTERVAL_SECONDS)
    return tracking


def report(
    jobs: Sequence[Job], tracking: Tracking, volume: SharedVolume, failures: int
) -> bool:
    """Prints the summary. True if the worker did what the contract says."""
    as_expected = True
    images_as_expected = True
    print("\n  #  status      duration  error")
    for number, job in enumerate(jobs, start=1):
        status = tracking.statuses[job.job_id]
        expected = EventStatus.ERROR if number <= failures else EventStatus.DONE
        result = volume.read_result(job.job_id)
        # `done` comes with a valid result file, `error` with none.
        consistent = (result is not None) == (status is EventStatus.DONE)
        as_expected = as_expected and status is expected and consistent
        event = tracking.events.get(job.job_id)
        # The worker keeps the image only after a failure the backend may retry.
        kept_for_a_retry = (
            event is not None
            and event.error is not None
            and event.error.code in RETRYABLE_ERROR_CODES
        )
        images_as_expected = images_as_expected and (
            volume.has_image(job) == kept_for_a_retry
        )
        print(_summary_line(number, status, result, event))

    fifo = tracking.started == [
        job.job_id for job in jobs if job.job_id in tracking.started
    ] and len(tracking.started) == len(jobs)
    print(f"\nexpected outcome for every job: {'yes' if as_expected else 'NO'}")
    print(f"processed in FIFO order:        {'yes' if fifo else 'NO'}")
    print(f"images kept only for a retry:   {'yes' if images_as_expected else 'NO'}")
    return as_expected and fifo and images_as_expected


def _summary_line(
    number: int,
    status: EventStatus | None,
    result: ResultFile | None,
    event: Event | None,
) -> str:
    label = status or "no answer"
    duration = f"{result.result.processing_ms:>5} ms" if result else "       -"
    error = event.error.code if event and event.error else "-"
    return f"{number:>3}  {label:<10}  {duration}  {error}"


def clean_up(jobs: Sequence[Job], root: Path) -> None:
    """What the backend does once a result is read: the job's folder is deleted."""
    for job in jobs:
        shutil.rmtree(root / JOBS_DIRECTORY / job.job_id, ignore_errors=True)


def main(argv: Sequence[str] | None = None) -> int:
    arguments = parse_arguments(argv)
    settings = get_settings()
    client = create_redis_client(settings)
    queue = JobQueue(
        client,
        stream=settings.ocr_jobs_stream,
        group=settings.ocr_consumer_group,
        consumer=settings.ocr_consumer_name,
    )
    volume = SharedVolume(settings.ocr_shared_dir)
    jobs = build_jobs(arguments.count, arguments.timeout)
    try:
        after = last_event_id(client, settings.ocr_events_stream)
        push(jobs, arguments.failures, queue, volume)
        if arguments.no_wait:
            return EXIT_OK
        tracking = follow(
            jobs, client, settings.ocr_events_stream, after, arguments.timeout
        )
        succeeded = report(jobs, tracking, volume, arguments.failures)
        clean_up(jobs, settings.ocr_shared_dir)
    except RedisError as error:
        # These jobs cannot be followed any more: their images are not left behind.
        clean_up(jobs, settings.ocr_shared_dir)
        # The type only: a Redis error message may contain the host of the instance.
        print(f"Redis unreachable ({type(error).__name__})", file=sys.stderr)
        return EXIT_REDIS_UNREACHABLE
    finally:
        client.close()
    return EXIT_OK if succeeded else EXIT_UNEXPECTED_OUTCOME


if __name__ == "__main__":
    raise SystemExit(main())
