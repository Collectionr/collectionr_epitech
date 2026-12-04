"""From the raw answers of the model to a CardReading (contract §5.3).

The model is asked for JSON objects (app/inference/prompt.py), one per look at the
picture. What it writes is never trusted: every field is checked here, and a value
that cannot be what is printed on a card becomes None. A field that was not read is
not an error (contract: « ne pas deviner »); a missing card is one, and so is a
first answer that is not the JSON asked for.
"""

import json
import math
import re
import unicodedata
from dataclasses import dataclass
from typing import Literal

from app.inference.engine import CardReading, NoCardDetectedError
from app.inference.qwen_model import Answer
from app.jobs.contract import (
    CARD_NAME_MAX_LENGTH,
    SET_CODE_MAX_LENGTH,
    SET_NUMBER_MAX_LENGTH,
)

# Version of the prompts and of the checks below, written in the `model_version` of
# every result: to be incremented when either changes what the worker answers.
READING_REVISION = 2

# The set code is no part of the confidence, so the backend cannot tell a code that
# was read from one that was made up: one the model gave less than this probability
# is dropped here. On the reference cards, no code kept this way is wrong (README).
SET_CODE_MIN_PROBABILITY = 0.5

# A box narrower or lower than this share of the picture is not that of a card.
BOX_MIN_SHARE = 0.05

# What the model writes when it gives a text instead of the null it was asked for.
# "..." is the placeholder of the prompt, copied as is.
_UNREAD = frozenset(
    {"null", "none", "n/a", "nul", "vide", "inconnu", "unknown", "illisible", "?"}
    | {"..."}
)

_LANGUAGES: dict[str, Literal["fr", "en"]] = {
    "fr": "fr",
    "français": "fr",
    "francais": "fr",
    "french": "fr",
    "en": "en",
    "anglais": "en",
    "english": "en",
}

# Kana, kanji or hangul. A card whose name is written with them is neither French
# nor English, and the model says "fr" of it all the same: the prompt gives it no
# other choice.
_EAST_ASIAN = re.compile(r"[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]")

# A set code as printed: three capitals or digits at least, then the language
# (`TWM FR`). Two letters alone are the language, read without the code.
_SET_CODE = re.compile(r"[A-Z0-9]{3,6}(?:[ -]?[A-Z]{2})?")
# The two numbers of a card number, as printed: `036/167`, `TG03/TG30`,
# `SV001/SV122`. Never more than three digits in a row: four are a Pokédex number
# (`N° 0404`), not a card number.
_SLASHED = r"[A-Z]{0,4}\d{1,3}[A-Z]?/[A-Z]{0,4}\d{1,3}"
# A card number: these two numbers, or a promo number, which has letters and no
# slash (`SWSH123`).
_SET_NUMBER = re.compile(rf"{_SLASHED}|(?P<letters>[A-Z]{{1,5}}) ?\d{{1,3}}")
# The two numbers inside a longer text, when the model copied what is printed next
# to them: the rarity of a Japanese card (`066/064 AR`), the set code. Nothing that
# could be a piece of a longer number on either side.
_SLASHED_INSIDE = re.compile(rf"(?<![A-Z0-9/]){_SLASHED}(?![A-Z0-9/])")
# Letters followed by digits that are not a promo number: the hit points of the card.
_HIT_POINTS = frozenset({"PV", "HP"})
_AROUND_SLASH = re.compile(r"\s*/\s*")
# The mark printed after the name of some cards, in a type of its own. The model
# reads it stuck to the name (`NoctaliVMAX`).
_NAME_MARK = re.compile(r"(?:VMAX|VSTAR|V-UNION|GX|EX|V)$")

_FENCE_START = re.compile(r"^```(?:json)?\s*")
_FENCE_END = re.compile(r"\s*```$")
_SPACES = re.compile(r"\s+")
# The value written for a key: a JSON string with its quotes, or a bare word (null).
_VALUE = r'"\s*:\s*("(?:[^"\\]|\\.)*"|[^\s,}"]+)'


@dataclass(frozen=True)
class CardBox:
    """Where the card is in the picture.

    The edges are shares of the width and of the height of the picture: 0 is its
    left or its top, 1 its right or its bottom.
    """

    left: float
    top: float
    right: float
    bottom: float
    # Wider than tall, in pixels: the card lies on its side in the picture.
    on_its_side: bool = False


@dataclass(frozen=True)
class Card:
    """What the whole picture told: which card it is, and where it is."""

    name: str | None = None
    language: Literal["fr", "en"] | None = None
    # Probability the model gave to the name it wrote. 0 without a name.
    name_probability: float = 0.0
    # None when the model did not say where the card is.
    box: CardBox | None = None


@dataclass(frozen=True)
class Name:
    """The name of the card, read again on its top."""

    name: str | None = None
    probability: float = 0.0


@dataclass(frozen=True)
class SmallPrint:
    """What the bottom of the card told, once enlarged."""

    set_number: str | None = None
    set_code: str | None = None
    # Probability the model gave to the number it wrote. 0 without a number.
    number_probability: float = 0.0


def read_card(answer: Answer) -> Card | None:
    """The card the model described on the whole picture, every field checked.

    None when the answer is not the JSON asked for: the model can be asked again.
    Raises NoCardDetectedError when the model saw no card in the picture.
    """
    fields = _parse(answer.text)
    if fields is None:
        return None
    if fields.get("card") is False:
        raise NoCardDetectedError("The model saw no card in the image")
    if "name" not in fields and "language" not in fields:
        return None

    name = _name(fields.get("name"))
    return Card(
        name=name,
        language=_language(fields.get("language")),
        name_probability=_probability(answer, "name") if name else 0.0,
        box=_box(fields.get("bbox_2d"), answer.picture_size),
    )


def read_name(answer: Answer) -> Name:
    """The name the model read on the top of the card. Empty when it read none."""
    name = _name((_parse(answer.text) or {}).get("name"))
    if name is None:
        return Name()
    return Name(name=name, probability=_probability(answer, "name"))


def read_small_print(answer: Answer) -> SmallPrint:
    """The number and the set code the model read on the bottom of the card.

    Empty when the answer is not the JSON asked for: these fields are then not read.
    """
    fields = _parse(answer.text)
    if fields is None:
        return SmallPrint()
    written_number = _text(fields.get("set_number"), SET_NUMBER_MAX_LENGTH)
    number = _set_number(written_number)
    code = _set_code(fields.get("set_code"), written_number)
    if _probability(answer, "set_code") < SET_CODE_MIN_PROBABILITY:
        code = None
    return SmallPrint(
        set_number=number,
        set_code=code,
        number_probability=_probability(answer, "set_number") if number else 0.0,
    )


def reading_of(card: Card, small_print: SmallPrint) -> CardReading:
    """The reading of the contract, from what each look at the picture told.

    The confidence is that of the fields that identify the card (contract §6.4),
    from 0 to 1: the probabilities of the name and of the number, multiplied. 1 when
    the model saw no other way to read them, lower as it hesitated on a letter or a
    digit. 0 when none of them was read, or when the probabilities are not known.
    """
    probabilities = [
        probability
        for value, probability in (
            (card.name, card.name_probability),
            (small_print.set_number, small_print.number_probability),
        )
        if value is not None
    ]
    return CardReading(
        name=card.name,
        set_code=small_print.set_code,
        set_number=small_print.set_number,
        language=_language_of(card),
        # Not asked to the model (app/inference/prompt.py).
        rarity=None,
        confidence=round(math.prod(probabilities), 4) if probabilities else 0.0,
    )


def _parse(text: str) -> dict[str, object] | None:
    """The JSON object of an answer, even inside a Markdown fence or a sentence."""
    cleaned = _FENCE_END.sub("", _FENCE_START.sub("", text.strip()))
    candidates = [cleaned]
    start, end = cleaned.find("{"), cleaned.rfind("}")
    if 0 <= start < end:
        candidates.append(cleaned[start : end + 1])
    for candidate in candidates:
        try:
            parsed = json.loads(candidate)
        except (ValueError, RecursionError):
            continue
        if isinstance(parsed, dict) and parsed:
            return parsed
    return None


def _text(value: object, max_length: int) -> str | None:
    """A text the contract accepts, None if the model did not really give one."""
    if not isinstance(value, str):
        return None
    # Line breaks and runs of spaces become one space, then what is left of the
    # control and invisible characters (Unicode category C) is dropped.
    text = "".join(
        character
        for character in _SPACES.sub(" ", value)
        if not unicodedata.category(character).startswith("C")
    ).strip()
    if not text or text.casefold() in _UNREAD or len(text) > max_length:
        return None
    return text


def _name(value: object) -> str | None:
    name = _text(value, CARD_NAME_MAX_LENGTH)
    if name is None or not any(character.isalpha() for character in name):
        return None
    mark = _NAME_MARK.search(name)
    # Capitals right after a small letter: no name is written that way.
    if mark and mark.start() > 0 and name[mark.start() - 1].islower():
        name = f"{name[: mark.start()]} {mark.group()}"
    return name


def _set_number(written: str | None) -> str | None:
    if written is None:
        return None
    number = _AROUND_SLASH.sub("/", written).upper()
    match = _SET_NUMBER.fullmatch(number)
    if match is None:
        inside = _SLASHED_INSIDE.findall(number)
        # Two of them: which one is the number of the card cannot be told.
        return inside[0] if len(inside) == 1 else None
    if match.group("letters") in _HIT_POINTS:
        return None
    return number


def _set_code(value: object, written_number: str | None) -> str | None:
    code = _text(value, SET_CODE_MAX_LENGTH)
    if code is None:
        return None
    code = code.upper()
    if not _SET_CODE.fullmatch(code):
        return None
    # A piece of the number given as the code (`TG03` for `TG03/TG30`): the model
    # does that on a card that prints no set code.
    if written_number and _compact(code) in _compact(written_number):
        return None
    return code


def _language_of(card: Card) -> Literal["fr", "en"] | None:
    """The language the model gave, unless the name of the card rules it out."""
    if card.name is not None and _EAST_ASIAN.search(card.name):
        return None
    return card.language


def _language(value: object) -> Literal["fr", "en"] | None:
    if not isinstance(value, str):
        return None
    return _LANGUAGES.get(value.strip().casefold())


def _box(value: object, picture_size: tuple[int, int] | None) -> CardBox | None:
    """The box the model gave, in pixels of the picture it saw, as shares of it."""
    if picture_size is None or not isinstance(value, list) or len(value) != 4:
        return None
    corners = [
        float(corner)
        for corner in value
        if isinstance(corner, int | float) and not isinstance(corner, bool)
    ]
    if len(corners) != 4 or not all(math.isfinite(corner) for corner in corners):
        return None
    width, height = picture_size
    if width <= 0 or height <= 0:
        return None
    # The corners in any order, and no further than the edges of the picture.
    left, right = sorted(min(max(x, 0.0), width) for x in corners[0::2])
    top, bottom = sorted(min(max(y, 0.0), height) for y in corners[1::2])
    if right - left < BOX_MIN_SHARE * width or bottom - top < BOX_MIN_SHARE * height:
        return None
    return CardBox(
        left=left / width,
        top=top / height,
        right=right / width,
        bottom=bottom / height,
        on_its_side=right - left > bottom - top,
    )


def _compact(text: str) -> str:
    return _SPACES.sub("", text).upper()


def _probability(answer: Answer, field: str) -> float:
    """Probability the model gave to the value it wrote for a field. 0 if unknown."""
    match = re.search(f'"{field}{_VALUE}', answer.text)
    if match is None:
        return 0.0
    # Quotes included: the closing one says that the value stops there, the model
    # hesitates on it when it could have written more digits.
    value_start, value_end = match.span(1)
    log_probability, found, token_start = 0.0, False, 0
    for token in answer.tokens:
        if token_start < value_end and token.end > value_start:
            log_probability += token.log_probability
            found = True
        token_start = token.end
    return min(1.0, math.exp(log_probability)) if found else 0.0
