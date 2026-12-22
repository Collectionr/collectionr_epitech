import logging
import signal
from collections.abc import Callable, Iterator

import fakeredis
import pytest

from tcg_service.domain.entities.task import Task, WorkerRole
from tcg_service.infrastructure.queue.redis_streams_queue import RedisStreamsQueue
from tcg_service.interface.workers import runner, worker_api, worker_scraping


@pytest.fixture(autouse=True)
def isolated_process(
    monkeypatch: pytest.MonkeyPatch, tmp_path_factory: pytest.TempPathFactory
) -> Iterator[None]:
    """Restores what a worker changes in the process, and ignores the local `.env`."""
    monkeypatch.chdir(tmp_path_factory.mktemp("worker"))
    monkeypatch.delenv("REDIS_URL", raising=False)
    signal_handlers = {s: signal.getsignal(s) for s in runner.SHUTDOWN_SIGNALS}
    root = logging.getLogger()
    log_handlers, level = root.handlers[:], root.level
    yield
    for signum, handler in signal_handlers.items():
        signal.signal(signum, handler)
    root.handlers[:] = log_handlers
    root.setLevel(level)


class StopAfterTask:
    """Receives the shutdown signal while processing, as a K3s rollout would."""

    def handle(self, task: Task) -> None:
        signal.raise_signal(signal.SIGTERM)


@pytest.mark.parametrize(
    ("main", "role"),
    [(worker_api.main, WorkerRole.API), (worker_scraping.main, WorkerRole.SCRAPING)],
)
def test_reads_a_test_message_acknowledges_it_and_stops_on_sigterm(
    monkeypatch: pytest.MonkeyPatch, main: Callable[[], int], role: WorkerRole
) -> None:
    server = fakeredis.FakeServer()
    client = fakeredis.FakeRedis(server=server, protocol=2)
    client.xadd(role.stream, {"type": "test"})
    monkeypatch.setenv("REDIS_URL", "redis://redis.invalid:6379/0")
    monkeypatch.setattr(
        runner,
        "create_redis_client",
        lambda *_, **__: fakeredis.FakeRedis(server=server, protocol=2),
    )
    monkeypatch.setattr(runner, "LogTaskHandler", StopAfterTask)

    assert main() == 0

    summary = client.xpending(role.stream, role.consumer_group)
    assert isinstance(summary, dict)
    assert summary["pending"] == 0
    assert client.xlen(role.stream) == 0


def test_a_missing_variable_stops_the_start(
    capsys: pytest.CaptureFixture[str],
) -> None:
    assert runner.run_worker(WorkerRole.API) == 1

    assert '"variables": ["REDIS_URL"]' in capsys.readouterr().out


def test_an_unparsable_url_stops_the_start_without_quoting_it(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("REDIS_URL", "redis://:s3cr3t#pwd@host:6379/0")

    assert runner.run_worker(WorkerRole.API) == 1

    output = capsys.readouterr().out
    assert "REDIS_URL cannot be parsed" in output
    assert "s3cr3t" not in output


def test_an_unexpected_error_is_logged_as_json_without_its_message(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    # Kept out of the `raise` line: the call stack quotes source lines.
    message = "s3cr3t"

    def crash(_: object) -> None:
        raise TypeError(message)

    monkeypatch.setenv("REDIS_URL", "redis://redis.invalid:6379/0")
    monkeypatch.setattr(RedisStreamsQueue, "ensure_group", crash)

    assert runner.run_worker(WorkerRole.API) == 1

    output = capsys.readouterr()
    assert '"msg": "Worker crashed"' in output.out
    assert '"exc_type": "TypeError"' in output.out
    assert "s3cr3t" not in output.out + output.err
