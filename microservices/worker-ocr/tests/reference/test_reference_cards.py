"""The real model on the reference cards, through the queue (COLLR-741).

Skipped unless WORKER_OCR_REFERENCE_CARDS names the folder of the reference pictures,
which are not versioned (Models/Qwen_OCR/readme.md). It also needs a GPU and the
libraries of requirements-qwen.txt:

    WORKER_OCR_REFERENCE_CARDS=<folder> pytest -m model -s

Every annotated card of Models/Qwen_OCR/ground_truth.json goes the way of a real
scan: its picture in the shared volume, its job in the queue, the worker, then the
result file. What is read is compared with the answers, and logged next to what
the evaluation of the model measured on the same cards (COLLR-534): one JSON line
per card, then one for the scores, on stdout (`-s` shows them).

The worker is not compared with the evaluation field for field. It reads the name
and the number better: it looks at the bottom of the card again, enlarged, where
the evaluation read the whole picture at once (app/inference/qwen_engine.py). It
gives fewer set codes: the prompt of the evaluation gave as examples the set code
of 12 of the 15 cards, and the model copies an example when it cannot read the
card. The worker's prompts have none of them (app/inference/prompt.py).
"""

import json
import logging
import os
import re
import shutil
import statistics
import sys
import uuid
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path

import fakeredis
import pytest

from app.core.json_logging import JsonFormatter
from app.inference.engine import InferenceEngine
from app.inference.factory import create_engine
from app.jobs.contract import (
    IMAGE_BASENAME,
    IMAGE_EXTENSIONS,
    JOBS_DIRECTORY,
    PAYLOAD_FIELD,
    SCHEMA_VERSION,
)
from app.jobs.models import CardResult, Event, ImageMimeType, Job
from tests.conftest import EVENTS_STREAM, build_consumer, build_settings, entries_of

logger = logging.getLogger("tests.reference")

REFERENCE_CARDS_VARIABLE = "WORKER_OCR_REFERENCE_CARDS"
GROUND_TRUTH = Path(__file__).resolve().parents[2] / "Models/Qwen_OCR/ground_truth.json"

pytestmark = [
    pytest.mark.model,
    pytest.mark.skipif(
        not os.environ.get(REFERENCE_CARDS_VARIABLE),
        reason=f"{REFERENCE_CARDS_VARIABLE} is not set",
    ),
]

Answers = dict[str, dict[str, str | None]]

FIELDS = ("name", "set_code", "set_number")
# The fields a card is identified by: both must be right.
IDENTIFYING_FIELDS = ("name", "set_number")
# Share of the annotated fields read right during the evaluation of the model, on
# the same cards (Models/Qwen_OCR/readme.md), for the report.
EVALUATION = {"name": 14 / 15, "set_code": 12 / 12, "set_number": 11 / 15}
EVALUATION_IDENTIFIED = 10 / 15
# What the worker must still read right: one card less than what it was measured
# at when this was written (README, « Mesures sur les cartes de référence »), so
# that a slightly different machine passes and a real loss does not.
MINIMUM = {"name": 14 / 15, "set_number": 14 / 15}
MINIMUM_IDENTIFIED = 14 / 15

MIME_TYPES: dict[str, ImageMimeType] = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
}
# The whole set is queued at once: the last card waits for all the others.
DEADLINE = timedelta(minutes=30)


@dataclass(frozen=True)
class Scan:
    """What became of one picture sent through the queue."""

    picture: str
    statuses: list[str]
    result: CardResult | None
    image_left: bool


@dataclass(frozen=True)
class Scores:
    # Share of the annotated fields read right, per field.
    right: dict[str, float]
    # Share of the cards whose name and number are both right.
    identified: float


def build_job(picture: Path) -> Job:
    mime_type = MIME_TYPES[picture.suffix.lower()]
    job_id = str(uuid.uuid4())
    now = datetime.now(UTC)
    return Job(
        schema_version=SCHEMA_VERSION,
        job_id=job_id,
        image_path=(
            f"{JOBS_DIRECTORY}/{job_id}/{IMAGE_BASENAME}.{IMAGE_EXTENSIONS[mime_type]}"
        ),
        image_mime_type=mime_type,
        attempt=1,
        submitted_at=now,
        expires_at=now + DEADLINE,
    )


def scan(engine: InferenceEngine, root: Path, pictures: list[Path]) -> list[Scan]:
    """Plays the backend for these pictures, runs the worker, reads what it left."""
    client = fakeredis.FakeRedis()
    consumer, queue, _, volume = build_consumer(
        client, root, engine, clock=lambda: datetime.now(UTC)
    )
    jobs = [build_job(picture) for picture in pictures]
    for picture, job in zip(pictures, jobs, strict=True):
        image = volume.image_file(job)
        image.parent.mkdir(parents=True)
        shutil.copyfile(picture, image)
        queue.enqueue(job)

    consumer.run()

    events = [
        Event.model_validate_json(fields[PAYLOAD_FIELD.encode()])
        for fields in entries_of(client, EVENTS_STREAM)
    ]
    scans = []
    for picture, job in zip(pictures, jobs, strict=True):
        result = volume.read_result(job.job_id)
        scans.append(
            Scan(
                picture=picture.name,
                statuses=[
                    event.status if event.error is None else f"error:{event.error.code}"
                    for event in events
                    if event.job_id == job.job_id
                ],
                result=None if result is None else result.result,
                image_left=volume.has_image(job),
            )
        )
    return scans


def same(read: str | None, expected: str | None, field: str) -> bool:
    """The comparison of the evaluation: case and outer spaces are ignored, and the
    spaces inside a set code (`TWM FR` is `TWMFR`)."""

    def normalise(text: str) -> str:
        text = text.strip()
        if field == "set_code":
            text = re.sub(r"\s+", "", text)
        return text.casefold()

    if read is None or expected is None:
        return False
    return normalise(read) == normalise(expected)


def report(scans: list[Scan], answers: Answers) -> Scores:
    """Logs what was read of each card, then the scores next to the evaluation's."""
    right = dict.fromkeys(FIELDS, 0)
    annotated = dict.fromkeys(FIELDS, 0)
    made_up = unreadable = identified = 0
    for card in scans:
        assert card.result is not None, card.picture
        expected = answers[card.picture]
        read: dict[str, str | None] = {
            field: getattr(card.result, field) for field in FIELDS
        }
        for field in FIELDS:
            if expected[field] is None:
                # Really unreadable on the picture: anything read there is made up.
                unreadable += 1
                made_up += read[field] is not None
                continue
            annotated[field] += 1
            right[field] += same(read[field], expected[field], field)
        card_identified = all(
            same(read[field], expected[field], field) for field in IDENTIFYING_FIELDS
        )
        identified += card_identified
        logger.log(
            logging.INFO if card_identified else logging.WARNING,
            "Reference card read",
            extra={
                "picture": card.picture,
                "duration_ms": card.result.processing_ms,
                "confidence": card.result.confidence,
                "identified": card_identified,
                "read": {**read, "language": card.result.language},
                "expected": expected,
            },
        )

    durations = [card.result.processing_ms for card in scans if card.result]
    versions = {card.result.model_version for card in scans if card.result}
    logger.info(
        "Reference cards scored",
        extra={
            "model_version": ", ".join(sorted(versions)),
            "cards": len(scans),
            "identified": identified,
            # Fields read right, out of the fields annotated.
            "right": right,
            "annotated": annotated,
            # Fields filled although they cannot be read on the card.
            "made_up": made_up,
            "unreadable": unreadable,
            "median_duration_ms": round(statistics.median(durations)),
            # Shares measured by the evaluation of the model, on the same cards.
            "evaluation": {
                field: round(share, 3)
                for field, share in {
                    **EVALUATION,
                    "identified": EVALUATION_IDENTIFIED,
                }.items()
            },
        },
    )
    return Scores(
        right={field: right[field] / annotated[field] for field in FIELDS},
        identified=identified / len(scans),
    )


@pytest.fixture(scope="module", autouse=True)
def json_logs() -> Iterator[None]:
    """The report is written as the worker writes its logs: JSON lines on stdout."""
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(JsonFormatter())
    logger.addHandler(handler)
    logger.setLevel(logging.INFO)
    yield
    logger.removeHandler(handler)


@pytest.fixture(scope="module")
def engine() -> InferenceEngine:
    """The engine of the settings (OCR_QWEN_MODEL is read), loaded once."""
    loaded = create_engine(build_settings(ocr_model="qwen"))
    loaded.load()
    return loaded


@pytest.fixture(scope="module")
def answers() -> Answers:
    answers: Answers = json.loads(GROUND_TRUTH.read_text(encoding="utf-8"))
    return answers


@pytest.fixture(scope="module")
def scans(
    engine: InferenceEngine,
    answers: Answers,
    tmp_path_factory: pytest.TempPathFactory,
) -> list[Scan]:
    folder = Path(os.environ[REFERENCE_CARDS_VARIABLE])
    pictures = [folder / name for name in sorted(answers)]
    # A partial copy of the set would give scores that look right and are not.
    missing = [picture.name for picture in pictures if not picture.is_file()]
    assert not missing, f"reference pictures not found: {missing}"
    return scan(engine, tmp_path_factory.mktemp("volume"), pictures)


def test_every_card_ends_with_a_result_of_the_contract(scans: list[Scan]) -> None:
    for card in scans:
        assert card.statuses == ["processing", "done"], card.picture
        # Read back as the backend would: a result off contract is no result.
        assert card.result is not None, card.picture
        assert not card.image_left, card.picture


def test_the_cards_are_still_read_as_well_as_when_the_worker_was_measured(
    scans: list[Scan], answers: Answers
) -> None:
    scores = report(scans, answers)

    for field, minimum in MINIMUM.items():
        assert scores.right[field] >= minimum, field
    assert scores.identified >= MINIMUM_IDENTIFIED


def test_no_set_code_is_made_up(scans: list[Scan], answers: Answers) -> None:
    # The model cannot read the set code of these pictures, and says so by the low
    # probability it gives to what it writes: the worker then answers null.
    for card in scans:
        assert card.result is not None, card.picture
        code = card.result.set_code
        expected = answers[card.picture]["set_code"]
        assert code is None or same(code, expected, "set_code"), card.picture


def test_a_picture_without_a_card_is_reported(
    engine: InferenceEngine, tmp_path: Path
) -> None:
    from PIL import Image

    picture = tmp_path / "grey.png"
    Image.new("RGB", (900, 1200), (128, 128, 128)).save(picture)

    [card] = scan(engine, tmp_path / "volume", [picture])

    assert card.statuses == ["processing", "error:NO_CARD_DETECTED"]
    assert card.result is None


def test_a_file_that_is_not_a_picture_is_reported(
    engine: InferenceEngine, tmp_path: Path
) -> None:
    picture = tmp_path / "broken.jpg"
    picture.write_bytes(b"\xff\xd8\xff\xe0 the start of a JPEG, then nothing")

    [card] = scan(engine, tmp_path / "volume", [picture])

    assert card.statuses == ["processing", "error:IMAGE_UNREADABLE"]
    assert card.result is None
