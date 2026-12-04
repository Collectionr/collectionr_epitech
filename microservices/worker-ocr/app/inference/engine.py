from dataclasses import dataclass
from pathlib import Path
from typing import Literal, Protocol


class InferenceError(Exception):
    """The engine could not produce a result for this image.

    Its message never leaves the worker: the event sent to the backend carries a
    fixed text per error code. The subclasses let an engine say what went wrong; an
    InferenceError that is none of them is reported as a plain inference failure.
    """


class ImageUnreadableError(InferenceError):
    """The file is corrupted, or its format cannot be decoded."""


class NoCardDetectedError(InferenceError):
    """The image is readable but no card was found in it."""


class ModelUnavailableError(InferenceError):
    """The model cannot run right now (not loaded, not enough GPU memory)."""


class ModelLoadError(Exception):
    """The model cannot be loaded: the worker does not start without it.

    `reason` is a fixed text chosen by the engine, safe to log. The library error
    behind it, when there is one, is the `__cause__`: only its type is logged.
    """

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


@dataclass(frozen=True)
class CardReading:
    """What a model read off a card. A field it could not read stays None: no guess."""

    name: str | None = None
    # As printed on the card: `TWM FR`, `036/167` (zeros and prefixes kept).
    set_code: str | None = None
    set_number: str | None = None
    language: Literal["fr", "en"] | None = None
    rarity: str | None = None
    # Overall score, from 0 (a guess) to 1 (certain).
    confidence: float = 0.0


class InferenceEngine(Protocol):
    """What the worker needs from an OCR model. One implementation per model."""

    @property
    def name(self) -> str: ...

    @property
    def model_version(self) -> str:
        """Identifies the model and its version, written in every result."""
        ...

    def load(self) -> None:
        """Loads the model in memory. Called once, when the worker starts.

        Raises ModelLoadError if the model cannot be loaded.
        """
        ...

    def predict(self, image: Path) -> CardReading:
        """Runs the model on one image file. Raises InferenceError if it cannot."""
        ...
