"""From the raw answer of the model to a CardReading (contract §5.3).

The model is asked for a JSON object (app/inference/prompt.py). What it writes is
never trusted: every field is checked here, and a value that cannot be what is
printed on a card becomes None. A field that was not read is not an error
(contract: « ne pas deviner »); a missing card is one, and so is an answer that is
not the JSON asked for.
"""

import json
import math
import re
import unicodedata
from typing import Literal

from app.inference.engine import CardReading, NoCardDetectedError
from app.inference.qwen_model import Answer
from app.jobs.contract import (
    CARD_NAME_MAX_LENGTH,
    SET_CODE_MAX_LENGTH,
    SET_NUMBER_MAX_LENGTH,
)

# Version of the prompt and of the checks below, written in the `model_version` of
# every result: to be incremented when either changes what the worker answers.
READING_REVISION = 1

# The fields a card is identified by (contract §6.4): the confidence is theirs.
_IDENTIFYING_FIELDS = ("name", "set_number")
_FIELDS = (*_IDENTIFYING_FIELDS, "set_code", "language")

# The set code is no part of the confidence, so the backend cannot tell a code that
# was read from one that was made up: one the model gave less than this probability
# is dropped here. On the reference cards, every code it made up was under 0.25.
SET_CODE_MIN_PROBABILITY = 0.5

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

# A set code as printed: three capitals or digits at least, then the language
# (`TWM FR`). Two letters alone are the language, read without the code.
_SET_CODE = re.compile(r"[A-Z0-9]{3,6}(?:[ -]?[A-Z]{2})?")
# A card number as printed: `036/167`, `TG03/TG30`, `SV001/SV122`, or a promo number,
# which has letters and no slash (`SWSH123`). Never more than three digits in a row:
# four are a Pokédex number (`N° 0404`), not a card number.
_SET_NUMBER = re.compile(
    r"[A-Z]{0,4}\d{1,3}[A-Z]?/[A-Z]{0,4}\d{1,3}|(?P<letters>[A-Z]{1,5}) ?\d{1,3}"
)
# Letters followed by digits that are not a promo number: the hit points of the card.
_HIT_POINTS = frozenset({"PV", "HP"})
_AROUND_SLASH = re.compile(r"\s*/\s*")

_FENCE_START = re.compile(r"^```(?:json)?\s*")
_FENCE_END = re.compile(r"\s*```$")
_SPACES = re.compile(r"\s+")
# The value written for a key: a JSON string with its quotes, or a bare word (null).
_VALUE = r'"\s*:\s*("(?:[^"\\]|\\.)*"|[^\s,}"]+)'


def read_card(answer: Answer) -> CardReading | None:
    """The card the model described, every field checked.

    None when the answer is not the JSON asked for: the model can be asked again.
    Raises NoCardDetectedError when the model saw no card in the picture.
    """
    fields = _parse(answer.text)
    if fields is None:
        return None
    if fields.get("card") is False:
        raise NoCardDetectedError("The model saw no card in the image")
    if not any(field in fields for field in _FIELDS):
        return None

    written_number = _text(fields.get("set_number"), SET_NUMBER_MAX_LENGTH)
    reading = {
        "name": _name(fields.get("name")),
        "set_number": _set_number(written_number),
        "set_code": _set_code(fields.get("set_code"), written_number),
    }
    if _probability(answer, "set_code") < SET_CODE_MIN_PROBABILITY:
        reading["set_code"] = None
    return CardReading(
        name=reading["name"],
        set_code=reading["set_code"],
        set_number=reading["set_number"],
        language=_language(fields.get("language")),
        # Not asked to the model (app/inference/prompt.py).
        rarity=None,
        confidence=_confidence(
            answer,
            [field for field in _IDENTIFYING_FIELDS if reading[field] is not None],
        ),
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
    return name


def _set_number(written: str | None) -> str | None:
    if written is None:
        return None
    number = _AROUND_SLASH.sub("/", written).upper()
    match = _SET_NUMBER.fullmatch(number)
    if match is None or match.group("letters") in _HIT_POINTS:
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


def _language(value: object) -> Literal["fr", "en"] | None:
    if not isinstance(value, str):
        return None
    return _LANGUAGES.get(value.strip().casefold())


def _compact(text: str) -> str:
    return _SPACES.sub("", text).upper()


def _confidence(answer: Answer, fields: list[str]) -> float:
    """How sure the model was of the fields that identify the card, from 0 to 1.

    The probabilities of what it wrote for these fields, multiplied together: 1
    when it saw no other way to read them, lower as it hesitated on a letter or a
    digit. 0 when none of them was read, or when the probabilities are not known.
    """
    if not fields:
        return 0.0
    return round(math.prod(_probability(answer, field) for field in fields), 4)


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
