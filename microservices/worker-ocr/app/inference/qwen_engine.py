import logging
import re
from dataclasses import replace
from pathlib import Path
from typing import Protocol

from app.inference.engine import CardReading, InferenceError
from app.inference.postprocessing import (
    READING_REVISION,
    Card,
    CardBox,
    SmallPrint,
    read_card,
    read_name,
    read_small_print,
    reading_of,
)
from app.inference.prompt import CARD_PROMPT, NAME_PROMPT, SMALL_PRINT_PROMPT
from app.inference.qwen_model import QUANTIZATION, Answer, Region
from app.jobs.contract import MODEL_VERSION_MAX_LENGTH

logger = logging.getLogger(__name__)

# What is cut out of the card to be read enlarged, as shares of its height: the
# bottom, where its number and its set code are printed, and the top, where its
# name is. More than the lines themselves take: the box the model gives is not
# exact, and it is often that of the sleeve the card is in.
SMALL_PRINT_SHARE = 0.22
NAME_SHARE = 0.20
# The box is widened by this share of its sides before anything is cut out of it.
BOX_MARGIN = 0.03
# A name or a number the model gave at least this probability is not read again.
SURE_PROBABILITY = 0.9

_FOLDER_SEPARATORS = re.compile(r"[\\/]+")
_UNSAFE_CHARACTERS = re.compile(r"[^a-z0-9.]+")


class Picture(Protocol):
    """A picture the model can be asked about, as a whole or part by part."""

    def answer(
        self, prompt: str, *, region: Region | None = None, sample: bool = False
    ) -> Answer: ...


class VisionLanguageModel(Protocol):
    """What the engine needs from the model: text about a picture."""

    def load(self) -> None: ...

    def open(self, image: Path) -> Picture: ...


def model_version_of(model: str) -> str:
    """The `model_version` written in a result: which model read the card, and how.

    `Qwen/Qwen2.5-VL-7B-Instruct` gives `qwen2.5-vl-7b-instruct-nf4-2`: the name of
    the model (the last part of its id, or of its folder), how its weights are
    stored, then the revision of the prompts and of the post-processing.
    """
    last_part = _FOLDER_SEPARATORS.split(model.strip().rstrip("\\/"))[-1]
    name = _UNSAFE_CHARACTERS.sub("-", last_part.lower()).strip("-") or "qwen"
    suffix = f"-{QUANTIZATION}-{READING_REVISION}"
    return name[: MODEL_VERSION_MAX_LENGTH - len(suffix)].rstrip("-") + suffix


def small_print_regions(box: CardBox | None) -> list[Region]:
    """The bottom of the card, upright: where its number is printed.

    Two regions for a card that lies on its side: its top points to the left of the
    picture or to its right, and the model cannot tell which. Both are tried.
    """
    if box is None:
        # The model did not say where the card is: it is taken to fill the picture.
        return [Region(0.0, 1.0 - SMALL_PRINT_SHARE, 1.0, 1.0)]
    left, top, right, bottom = _widened(box)
    if not box.on_its_side:
        return [
            Region(left, bottom - (bottom - top) * SMALL_PRINT_SHARE, right, bottom)
        ]
    depth = (right - left) * SMALL_PRINT_SHARE
    return [
        # Top of the card on the left: its bottom is on the right of the picture,
        # and a quarter turn clockwise puts it upright.
        Region(right - depth, top, right, bottom, quarter_turns=1),
        Region(left, top, left + depth, bottom, quarter_turns=3),
    ]


def name_region(box: CardBox, quarter_turns: int) -> Region:
    """The top of a card that lies on its side, turned the way its number was read."""
    left, top, right, bottom = _widened(box)
    depth = (right - left) * NAME_SHARE
    if quarter_turns == 1:
        return Region(left, top, left + depth, bottom, quarter_turns=1)
    return Region(right - depth, top, right, bottom, quarter_turns=quarter_turns)


def _widened(box: CardBox) -> tuple[float, float, float, float]:
    """The edges of the box with its margin, no further than those of the picture."""
    across = (box.right - box.left) * BOX_MARGIN
    down = (box.bottom - box.top) * BOX_MARGIN
    return (
        max(0.0, box.left - across),
        max(0.0, box.top - down),
        min(1.0, box.right + across),
        min(1.0, box.bottom + down),
    )


class QwenEngine:
    """The real engine: Qwen2.5-VL reads the card, what it answers is checked.

    The card is looked at in several times, each one a question to the model
    (app/inference/prompt.py) whose answer app/inference/postprocessing.py checks
    field by field:

    1. The whole picture: the name of the card, its language, and where it is.
    2. The bottom of the card, enlarged: its number and its set code. They are too
       small to be read on the whole picture.
    3. For a card that lies on its side, when its name was not read for sure: the
       top of the card, upright, for its name.

    A first answer that is not the JSON asked for is asked again once, then the job
    fails. What the other looks do not give is a field left empty.
    """

    name = "qwen"

    def __init__(self, model: VisionLanguageModel, model_version: str) -> None:
        self._model = model
        self.model_version = model_version

    def load(self) -> None:
        self._model.load()

    def predict(self, image: Path) -> CardReading:
        picture = self._model.open(image)
        card = self._card(picture)
        small_print, region = self._small_print(picture, card.box)
        if (
            card.box is not None
            and card.box.on_its_side
            # Which way up the card is: only known once its number was read.
            and small_print.set_number is not None
            and card.name_probability < SURE_PROBABILITY
        ):
            card = self._name_read_upright(
                picture, card, name_region(card.box, region.quarter_turns)
            )
        return reading_of(card, small_print)

    def _card(self, picture: Picture) -> Card:
        card = read_card(picture.answer(CARD_PROMPT))
        if card is None:
            # The most likely answer was unusable (cut short, stuck on a character):
            # the same question gives it again, unless the answer is drawn this time.
            logger.warning("Model answer unusable, asked again")
            card = read_card(picture.answer(CARD_PROMPT, sample=True))
        if card is None:
            raise InferenceError("The model did not answer the expected JSON")
        return card

    def _small_print(
        self, picture: Picture, box: CardBox | None
    ) -> tuple[SmallPrint, Region]:
        """The number and the set code, and the region they were read in."""
        reads: list[tuple[SmallPrint, Region]] = []
        for region in small_print_regions(box):
            read = read_small_print(picture.answer(SMALL_PRINT_PROMPT, region=region))
            reads.append((read, region))
            if (
                read.set_number is not None
                and read.number_probability >= SURE_PROBABILITY
            ):
                # The right way up: the other one shows the top of the card.
                break
        # A number first, then the one the model was the surest of: upside down, it
        # reads none, or one it does not believe in.
        return max(
            reads,
            key=lambda read: (
                read[0].set_number is not None,
                read[0].number_probability,
            ),
        )

    def _name_read_upright(self, picture: Picture, card: Card, region: Region) -> Card:
        """The card with the likeliest of its two names: sideways, or upright."""
        upright = read_name(picture.answer(NAME_PROMPT, region=region))
        if upright.name is None or upright.probability <= card.name_probability:
            return card
        return replace(card, name=upright.name, name_probability=upright.probability)
