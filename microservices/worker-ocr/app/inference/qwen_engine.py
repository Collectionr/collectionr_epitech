import logging
import re
from pathlib import Path
from typing import Protocol

from app.inference.engine import CardReading, InferenceError
from app.inference.postprocessing import READING_REVISION, read_card
from app.inference.prompt import CARD_PROMPT
from app.inference.qwen_model import QUANTIZATION, Answer
from app.jobs.contract import MODEL_VERSION_MAX_LENGTH

logger = logging.getLogger(__name__)

_FOLDER_SEPARATORS = re.compile(r"[\\/]+")
_UNSAFE_CHARACTERS = re.compile(r"[^a-z0-9.]+")


class VisionLanguageModel(Protocol):
    """What the engine needs from the model: text about an image."""

    def load(self) -> None: ...

    def answer(self, image: Path, prompt: str, *, sample: bool = False) -> Answer: ...


def model_version_of(model: str) -> str:
    """The `model_version` written in a result: which model read the card, and how.

    `Qwen/Qwen2.5-VL-7B-Instruct` gives `qwen2.5-vl-7b-instruct-nf4-1`: the name of
    the model (the last part of its id, or of its folder), how its weights are
    stored, then the revision of the prompt and of the post-processing.
    """
    last_part = _FOLDER_SEPARATORS.split(model.strip().rstrip("\\/"))[-1]
    name = _UNSAFE_CHARACTERS.sub("-", last_part.lower()).strip("-") or "qwen"
    suffix = f"-{QUANTIZATION}-{READING_REVISION}"
    return name[: MODEL_VERSION_MAX_LENGTH - len(suffix)].rstrip("-") + suffix


class QwenEngine:
    """The real engine: Qwen2.5-VL reads the card, its answer is checked field by field.

    The model writes a JSON object (app/inference/prompt.py), which
    app/inference/postprocessing.py turns into a CardReading. An answer that is not
    that JSON is asked again once, then the job fails.
    """

    name = "qwen"

    def __init__(self, model: VisionLanguageModel, model_version: str) -> None:
        self._model = model
        self.model_version = model_version

    def load(self) -> None:
        self._model.load()

    def predict(self, image: Path) -> CardReading:
        reading = read_card(self._model.answer(image, CARD_PROMPT))
        if reading is None:
            # The most likely answer was unusable (cut short, stuck on a character):
            # the same question gives it again, unless the answer is drawn this time.
            logger.warning("Model answer unusable, asked again")
            reading = read_card(self._model.answer(image, CARD_PROMPT, sample=True))
        if reading is None:
            raise InferenceError("The model did not answer the expected JSON")
        return reading
