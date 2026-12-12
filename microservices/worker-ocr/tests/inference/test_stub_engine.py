from pathlib import Path

import pytest

from app.inference.engine import (
    ImageUnreadableError,
    InferenceError,
    NoCardDetectedError,
)
from app.inference.factory import create_engine
from app.inference.stub_engine import (
    FAILURE_MARKER,
    FAILURE_MARKERS,
    SAMPLE_READING,
    StubEngine,
)
from app.jobs.models import CardResult
from tests.conftest import build_settings


@pytest.fixture
def image(tmp_path: Path) -> Path:
    """A file that is not a picture: the fake engine does not decode it."""
    file = tmp_path / "input.jpg"
    file.write_bytes(b"not a real image")
    return file


def test_predict_answers_the_sample_card(image: Path) -> None:
    engine = StubEngine()
    engine.load()

    assert engine.predict(image) == SAMPLE_READING


def test_the_sample_card_is_a_result_the_contract_accepts() -> None:
    engine = StubEngine()

    result = CardResult(
        name=SAMPLE_READING.name,
        set_code=SAMPLE_READING.set_code,
        set_number=SAMPLE_READING.set_number,
        language=SAMPLE_READING.language,
        rarity=SAMPLE_READING.rarity,
        confidence=SAMPLE_READING.confidence,
        model_version=engine.model_version,
        processing_ms=0,
    )

    assert result.name == "Funécire"


def test_predict_waits_for_the_configured_delay(image: Path) -> None:
    waits: list[float] = []
    engine = StubEngine(delay=1.5, sleep=waits.append)

    engine.predict(image)

    assert waits == [1.5]


def test_predict_does_not_wait_without_delay(image: Path) -> None:
    waits: list[float] = []

    StubEngine(sleep=waits.append).predict(image)

    assert waits == []


@pytest.mark.parametrize(
    ("marker", "failure"),
    [
        (b"stub:fail", InferenceError),
        (b"stub:unreadable", ImageUnreadableError),
        (b"stub:no-card", NoCardDetectedError),
    ],
)
def test_an_image_starting_with_a_marker_simulates_a_failure(
    image: Path, marker: bytes, failure: type[InferenceError]
) -> None:
    assert FAILURE_MARKERS[marker] is failure
    image.write_bytes(marker + b" and whatever follows")

    with pytest.raises(InferenceError) as error:
        StubEngine().predict(image)

    assert type(error.value) is failure


def test_a_marker_is_only_looked_for_at_the_start_of_the_image(image: Path) -> None:
    image.write_bytes(b"picture " + FAILURE_MARKER)

    assert StubEngine().predict(image) == SAMPLE_READING


def test_factory_builds_the_engine_selected_by_the_settings(image: Path) -> None:
    waits: list[float] = []
    engine = create_engine(build_settings(ocr_model="stub", ocr_stub_delay=2))

    assert isinstance(engine, StubEngine)
    assert engine.name == "stub"
    assert engine.model_version == "stub"
    engine._sleep = waits.append
    engine.predict(image)
    assert waits == [2.0]
