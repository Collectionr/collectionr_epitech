import json
from pathlib import Path

import pytest

from app.jobs.contract import MESSAGE_MAX_BYTES
from app.jobs.models import Job, ResultFile
from app.jobs.volume import SharedVolume
from tests.conftest import CONTRACT_EXAMPLES, build_job

JOB_ID = "a3f8c1d2-4e56-7890-abcd-ef1234567890"
OTHER_JOB_ID = "00000000-0000-4000-8000-000000000000"


def example(name: str) -> str:
    return (CONTRACT_EXAMPLES / name).read_text(encoding="utf-8")


def example_result(name: str = "result-file.json") -> ResultFile:
    return ResultFile.model_validate_json(example(name))


@pytest.fixture
def volume(tmp_path: Path) -> SharedVolume:
    return SharedVolume(tmp_path)


@pytest.fixture
def job(tmp_path: Path) -> Job:
    """A job whose folder exists, as the backend creates it before queueing."""
    job = build_job(JOB_ID)
    (tmp_path / "jobs" / JOB_ID).mkdir(parents=True)
    return job


def test_the_image_is_looked_for_in_the_folder_of_the_job(
    volume: SharedVolume, job: Job, tmp_path: Path
) -> None:
    assert volume.image_file(job) == tmp_path / "jobs" / JOB_ID / "input.jpg"


def test_the_image_is_seen_once_the_backend_wrote_it(
    volume: SharedVolume, job: Job
) -> None:
    assert not volume.has_image(job)

    volume.image_file(job).write_bytes(b"card")

    assert volume.has_image(job)


def test_a_folder_named_like_the_image_is_not_an_image(
    volume: SharedVolume, job: Job
) -> None:
    volume.image_file(job).mkdir()

    assert not volume.has_image(job)


def test_the_image_is_deleted_and_the_rest_of_the_folder_kept(
    volume: SharedVolume, job: Job
) -> None:
    volume.image_file(job).write_bytes(b"card")
    volume.write_result(example_result())

    volume.delete_image(job)

    assert not volume.has_image(job)
    assert volume.read_result(JOB_ID) is not None


def test_deleting_an_image_already_gone_is_harmless(
    volume: SharedVolume, job: Job
) -> None:
    volume.delete_image(job)

    assert not volume.has_image(job)


@pytest.mark.parametrize("name", ["result-file.json", "result-file-partial.json"])
def test_the_result_is_written_as_the_contract_shows_it(
    volume: SharedVolume, job: Job, tmp_path: Path, name: str
) -> None:
    volume.write_result(example_result(name))

    written = (tmp_path / "jobs" / JOB_ID / "result.json").read_text(encoding="utf-8")
    assert json.loads(written) == json.loads(example(name))


def test_the_temporary_file_is_gone_once_the_result_is_written(
    volume: SharedVolume, job: Job, tmp_path: Path
) -> None:
    volume.write_result(example_result())

    assert [file.name for file in (tmp_path / "jobs" / JOB_ID).iterdir()] == [
        "result.json"
    ]


def test_a_result_written_again_replaces_the_previous_one(
    volume: SharedVolume, job: Job
) -> None:
    volume.write_result(example_result("result-file-partial.json"))

    volume.write_result(example_result("result-file.json"))

    assert volume.read_result(JOB_ID) == example_result("result-file.json")


def test_a_result_cannot_be_written_without_the_folder_of_its_job(
    volume: SharedVolume,
) -> None:
    # The backend creates the folder with the image; the worker never does.
    with pytest.raises(OSError):
        volume.write_result(example_result())


def test_a_job_without_result_file_has_no_result(
    volume: SharedVolume, job: Job
) -> None:
    assert volume.read_result(JOB_ID) is None
    assert volume.read_result(OTHER_JOB_ID) is None


@pytest.mark.parametrize(
    "content",
    [
        b"",
        b'{"schema_version": 1, "job_id": "a3f8c1d2',
        b"not json",
        b"\xff\xfe",
        example("result-file.json").replace(JOB_ID, OTHER_JOB_ID).encode(),
        example("result-file.json")
        .replace('"schema_version": 1', '"schema_version": 2')
        .encode(),
        example("result-file.json").replace('"schema_version": 1,', "").encode(),
        example("result-file.json").encode() + b" " * MESSAGE_MAX_BYTES,
    ],
    ids=[
        "empty",
        "half written",
        "not json",
        "not utf-8",
        "result of another job",
        "unknown version",
        "no version",
        "oversized",
    ],
)
def test_a_result_file_that_cannot_be_trusted_is_no_result(
    volume: SharedVolume, job: Job, tmp_path: Path, content: bytes
) -> None:
    (tmp_path / "jobs" / JOB_ID / "result.json").write_bytes(content)

    assert volume.read_result(JOB_ID) is None
