from pathlib import Path

import pytest

from app.inference.engine import (
    CardReading,
    ImageUnreadableError,
    InferenceError,
    ModelLoadError,
    ModelUnavailableError,
    NoCardDetectedError,
)
from app.inference.factory import create_engine
from app.inference.prompt import CARD_PROMPT
from app.inference.qwen_engine import QwenEngine, model_version_of
from app.inference.qwen_model import Answer, QwenModel
from app.jobs.contract import MODEL_VERSION_MAX_LENGTH
from tests.conftest import build_settings, logged

IMAGE = Path("jobs/2b6838d7/input.jpg")
LUXIO = Answer('{"card": true, "name": "Luxio", "set_number": "067/167"}')
UNUSABLE = Answer('{"card": true, "name": "Lux')


class FakeModel:
    """A model that gives the scripted answers, one per question."""

    def __init__(self, *answers: Answer | Exception) -> None:
        self._answers = list(answers)
        self.loaded = False
        # (image, prompt, sample) of every question asked.
        self.questions: list[tuple[Path, str, bool]] = []

    def load(self) -> None:
        self.loaded = True

    def answer(self, image: Path, prompt: str, *, sample: bool = False) -> Answer:
        self.questions.append((image, prompt, sample))
        answer = self._answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer


def engine_on(*answers: Answer | Exception) -> tuple[QwenEngine, FakeModel]:
    model = FakeModel(*answers)
    return QwenEngine(model, model_version="qwen-test-1"), model


def test_load_loads_the_model() -> None:
    engine, model = engine_on()

    engine.load()

    assert model.loaded


def test_predict_asks_the_model_once_and_reads_its_answer() -> None:
    engine, model = engine_on(LUXIO)

    reading = engine.predict(IMAGE)

    assert reading == CardReading(name="Luxio", set_number="067/167")
    assert model.questions == [(IMAGE, CARD_PROMPT, False)]


def test_an_unusable_answer_is_asked_again_drawn_this_time(
    caplog: pytest.LogCaptureFixture,
) -> None:
    engine, model = engine_on(UNUSABLE, LUXIO)

    reading = engine.predict(IMAGE)

    assert reading.name == "Luxio"
    assert model.questions == [(IMAGE, CARD_PROMPT, False), (IMAGE, CARD_PROMPT, True)]
    assert len(logged(caplog, "Model answer unusable, asked again")) == 1


def test_two_unusable_answers_fail_the_inference() -> None:
    engine, model = engine_on(UNUSABLE, Answer("!!!!!!!!!!!!!!!!"))

    with pytest.raises(InferenceError) as error:
        engine.predict(IMAGE)

    # A plain failure: the backend may queue the job again.
    assert type(error.value) is InferenceError
    assert len(model.questions) == 2


def test_a_picture_without_a_card_is_not_asked_again() -> None:
    engine, model = engine_on(Answer('{"card": false}'))

    with pytest.raises(NoCardDetectedError):
        engine.predict(IMAGE)

    assert len(model.questions) == 1


@pytest.mark.parametrize(
    "failure",
    [
        ImageUnreadableError("Image could not be decoded"),
        ModelUnavailableError("GPU out of memory"),
        OSError("Input/output error"),
    ],
)
def test_a_failure_of_the_model_is_passed_on(failure: Exception) -> None:
    engine, model = engine_on(failure)

    with pytest.raises(type(failure)):
        engine.predict(IMAGE)

    assert len(model.questions) == 1


@pytest.mark.parametrize(
    ("model", "version"),
    [
        ("Qwen/Qwen2.5-VL-7B-Instruct", "qwen2.5-vl-7b-instruct-nf4-1"),
        ("Qwen/Qwen2.5-VL-3B-Instruct", "qwen2.5-vl-3b-instruct-nf4-1"),
        ("/models/qwen2.5-vl-7b/", "qwen2.5-vl-7b-nf4-1"),
        ("C:\\models\\Qwen 2.5 VL (7B)", "qwen-2.5-vl-7b-nf4-1"),
        ("  Qwen/Qwen2.5-VL-7B-Instruct  ", "qwen2.5-vl-7b-instruct-nf4-1"),
        ("///", "qwen-nf4-1"),
    ],
)
def test_the_model_version_names_the_model_and_how_it_is_read(
    model: str, version: str
) -> None:
    assert model_version_of(model) == version


def test_the_model_version_fits_in_a_result() -> None:
    version = model_version_of("some-team/" + "a-very-long-model-name-" * 10)

    assert len(version) <= MODEL_VERSION_MAX_LENGTH
    assert version.startswith("a-very-long-model-name-a-very-long-model-name-")
    assert version.endswith("-nf4-1")


def test_factory_builds_the_real_engine_without_loading_it() -> None:
    engine = create_engine(
        build_settings(ocr_model="qwen", ocr_qwen_model="Qwen/Qwen2.5-VL-3B-Instruct")
    )

    assert isinstance(engine, QwenEngine)
    assert engine.name == "qwen"
    assert engine.model_version == "qwen2.5-vl-3b-instruct-nf4-1"
    assert isinstance(engine._model, QwenModel)
    assert engine._model._model_id == "Qwen/Qwen2.5-VL-3B-Instruct"
    # Nothing is loaded yet: a job taken now would be told so.
    with pytest.raises(ModelUnavailableError):
        engine.predict(IMAGE)


def test_the_real_engine_cannot_be_loaded_without_its_libraries(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # What happens in the CI, and on a machine set up for the fake engine only.
    monkeypatch.setitem(__import__("sys").modules, "torch", None)
    engine = create_engine(build_settings(ocr_model="qwen"))

    with pytest.raises(ModelLoadError):
        engine.load()
