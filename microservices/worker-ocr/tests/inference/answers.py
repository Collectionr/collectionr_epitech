"""Answers of the model, as its wrapper hands them over, for the tests."""

import json
import math

from app.inference.qwen_model import Answer, Token

# Size the model saw the picture at, when a test does not say: a photo held upright.
PICTURE_SIZE = (1000, 1400)


def written(
    text: str,
    doubts: dict[str, float] | None = None,
    picture_size: tuple[int, int] | None = PICTURE_SIZE,
) -> Answer:
    """An answer the model wrote one character at a time, sure of each one.

    `doubts` gives the probability of the first character of a piece of the text
    instead.
    """
    log_probabilities = [0.0] * len(text)
    for piece, probability in (doubts or {}).items():
        log_probabilities[text.index(piece)] = math.log(probability)
    return Answer(
        text=text,
        tokens=tuple(
            Token(end=position + 1, log_probability=log_probability)
            for position, log_probability in enumerate(log_probabilities)
        ),
        picture_size=picture_size,
    )


def said(
    fields: dict[str, object],
    doubts: dict[str, float] | None = None,
    picture_size: tuple[int, int] | None = PICTURE_SIZE,
) -> Answer:
    """The answer of the model that gives these fields."""
    return written(json.dumps(fields, ensure_ascii=False), doubts, picture_size)
