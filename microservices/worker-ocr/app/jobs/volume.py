from pathlib import Path

from pydantic import ValidationError

from app.jobs.contract import (
    JOBS_DIRECTORY,
    MESSAGE_MAX_BYTES,
    RESULT_FILENAME,
    RESULT_TEMP_FILENAME,
)
from app.jobs.models import Job, ResultFile


class SharedVolume:
    """Files of the jobs on the volume shared with the backend (contract §4).

    The backend writes jobs/<job_id>/input.<ext>; the worker reads it, writes
    jobs/<job_id>/result.json next to it, then deletes the image. Every path is
    derived from a validated job: nothing else is ever opened. The volume is not a
    store, these files are temporary.
    """

    def __init__(self, root: Path) -> None:
        self._root = root

    def image_file(self, job: Job) -> Path:
        # `image_path` was checked by Job: it can only be jobs/<job_id>/input.<ext>.
        return self._root / job.image_path

    def has_image(self, job: Job) -> bool:
        return self.image_file(job).is_file()

    def delete_image(self, job: Job) -> None:
        """Removes the image once the job is over. Already gone is fine."""
        self.image_file(job).unlink(missing_ok=True)

    def read_result(self, job_id: str) -> ResultFile | None:
        """The result already written for this job, when a valid one is there.

        Anything else (no file, half a file, another job's file) is no result.
        """
        try:
            content = (self._job_directory(job_id) / RESULT_FILENAME).read_bytes()
        except OSError:
            return None
        if len(content) > MESSAGE_MAX_BYTES:
            return None
        try:
            result = ResultFile.model_validate_json(content)
        except ValidationError:
            return None
        return result if result.job_id == job_id else None

    def write_result(self, result: ResultFile) -> None:
        """Writes result.json so that the backend never reads half a file.

        The content goes to a temporary file first, renamed once complete: the
        rename is atomic, the final name either does not exist or is whole.
        """
        directory = self._job_directory(result.job_id)
        temporary = directory / RESULT_TEMP_FILENAME
        temporary.write_text(result.to_json(), encoding="utf-8")
        temporary.replace(directory / RESULT_FILENAME)

    def _job_directory(self, job_id: str) -> Path:
        return self._root / JOBS_DIRECTORY / job_id
