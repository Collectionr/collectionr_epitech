import pytest
from redis import Redis
from redis.exceptions import ResponseError

from app.jobs.contract import PAYLOAD_FIELD
from app.jobs.models import Job
from app.jobs.queue import RECOVERY_PAGE_SIZE, Delivery, JobQueue
from tests.conftest import GROUP, JOBS_STREAM, build_job, entries_of

TIMEOUT = 1


def build_queue(client: Redis, consumer: str = "worker-1") -> JobQueue:
    queue = JobQueue(client, stream=JOBS_STREAM, group=GROUP, consumer=consumer)
    queue.ensure_group()
    return queue


def claim(queue: JobQueue) -> Delivery:
    delivery = queue.claim(TIMEOUT)
    assert delivery is not None
    return delivery


def job_id_of(delivery: Delivery) -> str:
    assert delivery.payload is not None
    return Job.model_validate_json(delivery.payload).job_id


def enqueue_jobs(queue: JobQueue, count: int) -> list[str]:
    jobs = [build_job() for _ in range(count)]
    for job in jobs:
        queue.enqueue(job)
    return [job.job_id for job in jobs]


def test_jobs_are_claimed_first_in_first_out(redis_client: Redis) -> None:
    queue = build_queue(redis_client)
    queued = enqueue_jobs(queue, 3)

    claimed = [job_id_of(claim(queue)) for _ in range(3)]

    assert claimed == queued


def test_a_job_is_a_single_payload_field_holding_its_json(redis_client: Redis) -> None:
    queue = build_queue(redis_client)
    job = build_job()

    queue.enqueue(job)

    [fields] = entries_of(redis_client, JOBS_STREAM)
    assert list(fields) == [PAYLOAD_FIELD.encode()]
    assert Job.model_validate_json(fields[PAYLOAD_FIELD.encode()]) == job


def test_claim_returns_none_when_no_job_comes(redis_client: Redis) -> None:
    assert build_queue(redis_client).claim(TIMEOUT) is None


def test_creating_the_group_twice_is_harmless(redis_client: Redis) -> None:
    queue = build_queue(redis_client)
    [queued] = enqueue_jobs(queue, 1)

    queue.ensure_group()

    assert job_id_of(claim(queue)) == queued


def test_jobs_queued_before_the_first_worker_started_are_not_skipped(
    redis_client: Redis,
) -> None:
    queue = JobQueue(redis_client, stream=JOBS_STREAM, group=GROUP, consumer="worker-1")
    [queued] = enqueue_jobs(queue, 1)

    queue.ensure_group()

    assert job_id_of(claim(queue)) == queued


def test_a_redis_error_other_than_an_existing_group_is_not_hidden(
    redis_client: Redis,
) -> None:
    # The key exists but is not a stream.
    redis_client.set(JOBS_STREAM, "not a stream")
    queue = JobQueue(redis_client, stream=JOBS_STREAM, group=GROUP, consumer="worker-1")

    with pytest.raises(ResponseError):
        queue.ensure_group()


def test_a_claimed_job_stays_in_redis_until_it_is_acknowledged(
    redis_client: Redis,
) -> None:
    queue = build_queue(redis_client)
    enqueue_jobs(queue, 1)
    assert queue.unacknowledged_count() == 0

    delivery = claim(queue)
    assert queue.unacknowledged_count() == 1

    queue.ack(delivery)
    assert queue.unacknowledged_count() == 0


def test_an_acknowledged_job_leaves_the_stream(redis_client: Redis) -> None:
    queue = build_queue(redis_client)
    [_, waiting] = enqueue_jobs(queue, 2)
    delivery = claim(queue)
    # Taken or not, a job is still in the stream until it is acknowledged.
    assert redis_client.xlen(JOBS_STREAM) == 2

    queue.ack(delivery)

    # Only the job nobody finished is left, and it is still handed out.
    assert redis_client.xlen(JOBS_STREAM) == 1
    assert job_id_of(claim(queue)) == waiting


def test_a_job_goes_to_one_worker_only(redis_client: Redis) -> None:
    first = build_queue(redis_client, "worker-1")
    second = build_queue(redis_client, "worker-2")
    queued = enqueue_jobs(first, 2)

    claimed = [job_id_of(claim(first)), job_id_of(claim(second))]

    assert claimed == queued
    assert first.unacknowledged_count() == 2


def test_a_worker_finds_back_the_jobs_it_never_acknowledged(
    redis_client: Redis,
) -> None:
    queue = build_queue(redis_client)
    # More than one page, to go through the paging.
    queued = enqueue_jobs(queue, RECOVERY_PAGE_SIZE + 2)
    for _ in queued:
        claim(queue)

    unfinished = build_queue(redis_client).claim_unfinished()

    assert [job_id_of(delivery) for delivery in unfinished] == queued


def test_acknowledged_jobs_are_not_found_back(redis_client: Redis) -> None:
    queue = build_queue(redis_client)
    enqueue_jobs(queue, 2)
    queue.ack(claim(queue))
    kept = claim(queue)

    assert queue.claim_unfinished() == [kept]


def test_the_unfinished_jobs_of_another_worker_are_not_returned(
    redis_client: Redis,
) -> None:
    first = build_queue(redis_client, "worker-1")
    second = build_queue(redis_client, "worker-2")
    enqueue_jobs(first, 1)
    claim(first)

    assert second.claim_unfinished() == []


def test_jobs_of_a_dead_worker_are_taken_over(redis_client: Redis) -> None:
    dead = build_queue(redis_client, "worker-1")
    alive = build_queue(redis_client, "worker-2")
    [queued] = enqueue_jobs(dead, 1)
    claim(dead)

    [taken] = alive.claim_abandoned(min_idle=0)

    assert job_id_of(taken) == queued
    # The job now belongs to the worker that took it over.
    assert dead.claim_unfinished() == []
    assert alive.claim_unfinished() == [taken]
    alive.ack(taken)
    assert alive.unacknowledged_count() == 0


def test_a_job_a_worker_took_recently_is_left_to_it(redis_client: Redis) -> None:
    busy = build_queue(redis_client, "worker-1")
    other = build_queue(redis_client, "worker-2")
    enqueue_jobs(busy, 1)
    claim(busy)

    assert other.claim_abandoned(min_idle=3600) == []
    assert len(busy.claim_unfinished()) == 1


def test_a_message_that_is_not_utf8_is_delivered_as_it_is(redis_client: Redis) -> None:
    queue = build_queue(redis_client)
    redis_client.xadd(JOBS_STREAM, {PAYLOAD_FIELD: b"\xff\xfe"})

    assert claim(queue).payload == b"\xff\xfe"


def test_an_entry_without_payload_is_delivered_empty(redis_client: Redis) -> None:
    queue = build_queue(redis_client)
    redis_client.xadd(JOBS_STREAM, {"other": "field"})

    assert claim(queue).payload is None
