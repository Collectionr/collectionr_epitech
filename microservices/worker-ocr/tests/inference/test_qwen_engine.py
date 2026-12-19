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
from app.inference.postprocessing import CardBox
from app.inference.prompt import CARD_PROMPT, NAME_PROMPT, SMALL_PRINT_PROMPT
from app.inference.qwen_engine import (
    SURE_PROBABILITY,
    QwenEngine,
    model_version_of,
    name_region,
    small_print_regions,
)
from app.inference.qwen_model import Answer, QwenModel, Region
from app.jobs.contract import MODEL_VERSION_MAX_LENGTH
from tests.conftest import build_settings, logged
from tests.inference.answers import said

IMAGE = Path("jobs/2b6838d7/input.jpg")
# Boxes the model gives, in pixels of the picture it saw (1000 x 1400): a card held
# upright, and the same card lying on its side.
UPRIGHT = [100, 140, 900, 1260]
ON_ITS_SIDE = [100, 400, 900, 1000]
UNUSABLE = Answer('{"card": true, "name": "Lux')
# The bottom of the upright card and of the card on its side, each way up, then the
# top of the card on its side: its box, widened by 3 % of its sides.
BOTTOM = (0.076, 0.73744, 0.924, 0.924)
SIDE_TOP, SIDE_BOTTOM = 382 / 1400, 1018 / 1400
BOTTOM_IF_TOP_LEFT = (0.73744, SIDE_TOP, 0.924, SIDE_BOTTOM)
BOTTOM_IF_TOP_RIGHT = (0.076, SIDE_TOP, 0.26256, SIDE_BOTTOM)
TOP_IF_TOP_LEFT = (0.076, SIDE_TOP, 0.2456, SIDE_BOTTOM)
TOP_IF_TOP_RIGHT = (0.7544, SIDE_TOP, 0.924, SIDE_BOTTOM)


def card(
    name: str | None = "Luxio", box: object = UPRIGHT, sure: float = 1.0
) -> Answer:
    """The first answer of the model: the card, as sure of its name as said."""
    fields: dict[str, object] = {
        "card": True,
        "name": name,
        "language": "fr",
        "bbox_2d": box,
    }
    return said(fields, doubts={f'"{name}"': sure} if name else None)


def small_print(
    number: str | None = "067/167", code: str | None = "TWM FR", sure: float = 1.0
) -> Answer:
    fields: dict[str, object] = {"set_code": code, "set_number": number}
    return said(fields, doubts={f'"{number}"': sure} if number else None)


def name(name: str | None, sure: float = 1.0) -> Answer:
    return said({"name": name}, doubts={f'"{name}"': sure} if name else None)


def edges(region: Region | None) -> tuple[float, float, float, float]:
    assert region is not None
    return (region.left, region.top, region.right, region.bottom)


class FakeModel:
    """A model that gives the scripted answers, one per question.

    It stands for the picture it opens too: the questions are asked to it.
    """

    def __init__(self, *answers: Answer | Exception) -> None:
        self._answers = list(answers)
        self.loaded = False
        self.opened: list[Path] = []
        self.open_failure: Exception | None = None
        # (prompt, region, sample) of every question asked.
        self.questions: list[tuple[str, Region | None, bool]] = []

    def load(self) -> None:
        self.loaded = True

    def open(self, image: Path) -> "FakeModel":
        self.opened.append(image)
        if self.open_failure is not None:
            raise self.open_failure
        return self

    def answer(
        self, prompt: str, *, region: Region | None = None, sample: bool = False
    ) -> Answer:
        self.questions.append((prompt, region, sample))
        answer = self._answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer

    @property
    def looks(self) -> list[tuple[str, int | None]]:
        """Every question in short: its prompt, and how the part looked at is turned."""
        return [
            (prompt, None if region is None else region.quarter_turns)
            for prompt, region, _ in self.questions
        ]


def engine_on(*answers: Answer | Exception) -> tuple[QwenEngine, FakeModel]:
    model = FakeModel(*answers)
    return QwenEngine(model, model_version="qwen-test-2"), model


def test_load_loads_the_model() -> None:
    engine, model = engine_on()

    engine.load()

    assert model.loaded


# --- A card held upright -------------------------------------------------------------


def test_predict_reads_the_card_then_the_bottom_of_it_enlarged() -> None:
    engine, model = engine_on(card(sure=0.9), small_print(sure=0.8))

    reading = engine.predict(IMAGE)

    assert reading == CardReading(
        name="Luxio",
        set_code="TWM FR",
        set_number="067/167",
        language="fr",
        confidence=0.72,
    )
    # The file is read once, for both looks.
    assert model.opened == [IMAGE]
    first, second = model.questions
    assert first == (CARD_PROMPT, None, False)
    prompt, region, sample = second
    assert (prompt, sample) == (SMALL_PRINT_PROMPT, False)
    assert edges(region) == pytest.approx(BOTTOM)
    assert region is not None
    assert region.quarter_turns == 0


def test_the_bottom_of_the_picture_is_read_when_the_model_gave_no_box() -> None:
    engine, model = engine_on(card(box=None), small_print())

    reading = engine.predict(IMAGE)

    assert reading.set_number == "067/167"
    _, region, _ = model.questions[1]
    assert edges(region) == pytest.approx((0.0, 0.78, 1.0, 1.0))


def test_a_number_that_cannot_be_read_is_left_empty() -> None:
    engine, model = engine_on(card(sure=0.9), small_print(number=None, code=None))

    reading = engine.predict(IMAGE)

    # The card is still the one read: its name alone gives the confidence.
    assert reading == CardReading(name="Luxio", language="fr", confidence=0.9)
    assert len(model.questions) == 2


def test_an_unusable_answer_about_the_bottom_is_not_asked_again() -> None:
    engine, model = engine_on(card(), Answer('{"set_code": "TWM FR", "set_num'))

    reading = engine.predict(IMAGE)

    assert reading.name == "Luxio"
    assert reading.set_number is None
    assert len(model.questions) == 2


def test_the_name_of_an_upright_card_is_not_read_again() -> None:
    # Unsure of it, but the top of an upright card says nothing more than the
    # whole picture did.
    engine, model = engine_on(card(sure=0.4), small_print())

    reading = engine.predict(IMAGE)

    assert reading.confidence == pytest.approx(0.4)
    assert model.looks == [(CARD_PROMPT, None), (SMALL_PRINT_PROMPT, 0)]


# --- The first answer ----------------------------------------------------------------


def test_an_unusable_answer_is_asked_again_drawn_this_time(
    caplog: pytest.LogCaptureFixture,
) -> None:
    engine, model = engine_on(UNUSABLE, card(), small_print())

    reading = engine.predict(IMAGE)

    assert reading.name == "Luxio"
    assert reading.set_number == "067/167"
    assert model.questions[:2] == [
        (CARD_PROMPT, None, False),
        (CARD_PROMPT, None, True),
    ]
    assert len(logged(caplog, "Model answer unusable, asked again")) == 1


def test_two_unusable_answers_fail_the_inference() -> None:
    engine, model = engine_on(UNUSABLE, Answer("!!!!!!!!!!!!!!!!"))

    with pytest.raises(InferenceError) as error:
        engine.predict(IMAGE)

    # A plain failure: the backend may queue the job again.
    assert type(error.value) is InferenceError
    assert len(model.questions) == 2


def test_a_picture_without_a_card_is_not_looked_at_further() -> None:
    engine, model = engine_on(Answer('{"card": false}'))

    with pytest.raises(NoCardDetectedError):
        engine.predict(IMAGE)

    assert len(model.questions) == 1


@pytest.mark.parametrize(
    "failure",
    [
        ImageUnreadableError("Image could not be decoded"),
        ModelUnavailableError("Model is not loaded"),
        OSError("Input/output error"),
    ],
)
def test_a_file_that_cannot_be_opened_is_passed_on(failure: Exception) -> None:
    engine, model = engine_on()
    model.open_failure = failure

    with pytest.raises(type(failure)):
        engine.predict(IMAGE)

    assert model.questions == []


@pytest.mark.parametrize(
    "failure",
    [ModelUnavailableError("GPU out of memory"), RuntimeError("CUDA error")],
)
@pytest.mark.parametrize("looks_before", [0, 1])
def test_a_failure_of_the_model_is_passed_on_whatever_the_look(
    failure: Exception, looks_before: int
) -> None:
    engine, model = engine_on(*[card()][:looks_before], failure)

    with pytest.raises(type(failure)):
        engine.predict(IMAGE)

    assert len(model.questions) == looks_before + 1


# --- A card that lies on its side ----------------------------------------------------


def test_the_bottom_of_a_card_on_its_side_is_read_upright() -> None:
    engine, model = engine_on(card(box=ON_ITS_SIDE), small_print(sure=0.95))

    reading = engine.predict(IMAGE)

    assert reading.set_number == "067/167"
    # Read for sure the first way up: the other end of the card is not looked at.
    assert model.looks == [(CARD_PROMPT, None), (SMALL_PRINT_PROMPT, 1)]
    _, region, _ = model.questions[1]
    assert edges(region) == pytest.approx(BOTTOM_IF_TOP_LEFT)


def test_the_other_way_up_is_tried_when_the_number_is_not_read_for_sure() -> None:
    engine, model = engine_on(
        card(box=ON_ITS_SIDE),
        # The top of the card, upside down: its hit points taken for a number.
        small_print(number="09/60", code=None, sure=0.4),
        small_print(sure=0.99),
    )

    reading = engine.predict(IMAGE)

    assert reading.set_number == "067/167"
    assert reading.set_code == "TWM FR"
    assert reading.confidence == pytest.approx(0.99)
    assert model.looks == [
        (CARD_PROMPT, None),
        (SMALL_PRINT_PROMPT, 1),
        (SMALL_PRINT_PROMPT, 3),
    ]
    _, region, _ = model.questions[2]
    assert edges(region) == pytest.approx(BOTTOM_IF_TOP_RIGHT)


def test_the_surest_of_the_two_ways_up_is_kept() -> None:
    engine, _ = engine_on(
        card(box=ON_ITS_SIDE),
        small_print(sure=0.8),
        small_print(number="09/60", code="BASE", sure=0.3),
    )

    reading = engine.predict(IMAGE)

    assert reading.set_number == "067/167"
    assert reading.set_code == "TWM FR"


def test_a_number_is_kept_over_no_number_however_unsure() -> None:
    engine, _ = engine_on(
        card(box=ON_ITS_SIDE),
        small_print(number=None, code=None),
        small_print(sure=0.1),
    )

    assert engine.predict(IMAGE).set_number == "067/167"


def test_a_number_is_tried_both_ways_when_its_probability_is_not_known() -> None:
    engine, model = engine_on(
        card(box=ON_ITS_SIDE),
        Answer('{"set_code": null, "set_number": "067/167"}'),
        small_print(number=None, code=None),
    )

    reading = engine.predict(IMAGE)

    assert reading.set_number == "067/167"
    assert len(model.questions) == 3


def test_the_name_of_a_card_on_its_side_is_read_again_upright_when_unsure() -> None:
    engine, model = engine_on(
        # The name of an attack, read on the card lying on its side.
        card(name="Charbon Mutant", box=ON_ITS_SIDE, sure=0.6),
        small_print(number="036/167", sure=0.95),
        name("Funécire", sure=0.9),
    )

    reading = engine.predict(IMAGE)

    assert reading.name == "Funécire"
    assert reading.confidence == pytest.approx(0.9 * 0.95)
    assert model.looks == [
        (CARD_PROMPT, None),
        (SMALL_PRINT_PROMPT, 1),
        (NAME_PROMPT, 1),
    ]
    # The top of the card: the end opposite to the one its number was read on.
    _, region, _ = model.questions[2]
    assert edges(region) == pytest.approx(TOP_IF_TOP_LEFT)


def test_the_name_is_read_the_way_up_the_number_was() -> None:
    engine, model = engine_on(
        card(box=ON_ITS_SIDE, sure=0.6),
        small_print(number=None, code=None),
        small_print(sure=0.95),
        name("Luxio", sure=0.97),
    )

    reading = engine.predict(IMAGE)

    # The same name, read twice: as sure as the surest of the two.
    assert reading.name == "Luxio"
    assert reading.confidence == pytest.approx(0.97 * 0.95)
    assert model.looks[2:] == [(SMALL_PRINT_PROMPT, 3), (NAME_PROMPT, 3)]
    _, region, _ = model.questions[3]
    assert edges(region) == pytest.approx(TOP_IF_TOP_RIGHT)


@pytest.mark.parametrize(
    "upright",
    [name("Luxray", sure=0.5), name(None), Answer("Je ne lis pas le nom.")],
)
def test_the_name_read_sideways_is_kept_when_upright_is_not_surer(
    upright: Answer,
) -> None:
    engine, model = engine_on(
        card(box=ON_ITS_SIDE, sure=0.6), small_print(sure=0.95), upright
    )

    reading = engine.predict(IMAGE)

    assert reading.name == "Luxio"
    assert reading.confidence == pytest.approx(0.6 * 0.95)
    assert len(model.questions) == 3


def test_a_name_that_was_not_read_sideways_is_read_upright() -> None:
    engine, _ = engine_on(
        card(name=None, box=ON_ITS_SIDE), small_print(sure=0.95), name("Luxio", 0.9)
    )

    assert engine.predict(IMAGE).name == "Luxio"


def test_a_name_read_for_sure_sideways_is_not_read_again() -> None:
    engine, model = engine_on(
        card(box=ON_ITS_SIDE, sure=SURE_PROBABILITY), small_print(sure=0.95)
    )

    engine.predict(IMAGE)

    assert len(model.questions) == 2


def test_the_name_is_not_read_again_when_no_way_up_gave_a_number() -> None:
    # Which end of the card is its top is then not known.
    engine, model = engine_on(
        card(box=ON_ITS_SIDE, sure=0.6),
        small_print(number=None, code=None),
        small_print(number=None, code=None),
    )

    reading = engine.predict(IMAGE)

    assert reading == CardReading(name="Luxio", language="fr", confidence=0.6)
    assert len(model.questions) == 3


# --- Where to look -------------------------------------------------------------------


def test_the_parts_looked_at_stay_inside_the_picture() -> None:
    whole = CardBox(0.0, 0.0, 1.0, 1.0)
    on_its_side = CardBox(0.0, 0.0, 1.0, 1.0, on_its_side=True)

    [bottom] = small_print_regions(whole)
    left, right = small_print_regions(on_its_side)

    assert edges(bottom) == pytest.approx((0.0, 0.78, 1.0, 1.0))
    assert edges(left) == pytest.approx((0.78, 0.0, 1.0, 1.0))
    assert edges(right) == pytest.approx((0.0, 0.0, 0.22, 1.0))
    assert edges(name_region(on_its_side, 1)) == pytest.approx((0.0, 0.0, 0.2, 1.0))
    assert edges(name_region(on_its_side, 3)) == pytest.approx((0.8, 0.0, 1.0, 1.0))


def test_each_way_up_of_a_card_on_its_side_has_its_bottom_and_its_top() -> None:
    box = CardBox(0.1, 0.3, 0.9, 0.7, on_its_side=True)

    top_left, top_right = small_print_regions(box)

    # Top of the card on the left: a quarter turn clockwise puts it upright, its
    # bottom is on the right of the picture and its name on the left.
    assert top_left.quarter_turns == 1
    assert top_left.left > 0.5
    assert name_region(box, 1).right < 0.5
    assert name_region(box, 1).quarter_turns == 1
    # Top on the right: three quarter turns, and the other ends.
    assert top_right.quarter_turns == 3
    assert top_right.right < 0.5
    assert name_region(box, 3).left > 0.5
    assert name_region(box, 3).quarter_turns == 3


# --- The version written in the results ----------------------------------------------


@pytest.mark.parametrize(
    ("model", "version"),
    [
        ("Qwen/Qwen2.5-VL-7B-Instruct", "qwen2.5-vl-7b-instruct-nf4-2"),
        ("Qwen/Qwen2.5-VL-3B-Instruct", "qwen2.5-vl-3b-instruct-nf4-2"),
        ("/models/qwen2.5-vl-7b/", "qwen2.5-vl-7b-nf4-2"),
        ("C:\\models\\Qwen 2.5 VL (7B)", "qwen-2.5-vl-7b-nf4-2"),
        ("  Qwen/Qwen2.5-VL-7B-Instruct  ", "qwen2.5-vl-7b-instruct-nf4-2"),
        ("///", "qwen-nf4-2"),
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
    assert version.endswith("-nf4-2")


def test_factory_builds_the_real_engine_without_loading_it() -> None:
    engine = create_engine(
        build_settings(ocr_model="qwen", ocr_qwen_model="Qwen/Qwen2.5-VL-3B-Instruct")
    )

    assert isinstance(engine, QwenEngine)
    assert engine.name == "qwen"
    assert engine.model_version == "qwen2.5-vl-3b-instruct-nf4-2"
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
