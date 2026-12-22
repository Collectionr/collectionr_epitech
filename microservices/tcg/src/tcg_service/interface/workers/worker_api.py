"""Worker TCG API: `python -m tcg_service.interface.workers.worker_api`."""

from tcg_service.domain.entities.task import WorkerRole
from tcg_service.interface.workers.runner import run_worker


def main() -> int:
    return run_worker(WorkerRole.API)


if __name__ == "__main__":
    raise SystemExit(main())
