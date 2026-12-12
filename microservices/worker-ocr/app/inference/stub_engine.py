import time
from collections.abc import Callable
from pathlib import Path

from app.inference.engine import (
    CardReading,
    ImageUnreadableError,
    InferenceError,
    NoCardDetectedError,
)

# An image file starting with one of these markers simulates the matching failure.
FAILURE_MARKER = b"stub:fail"
FAILURE_MARKERS: dict[bytes, type[InferenceError]] = {
    FAILURE_MARKER: InferenceError,
    b"stub:unreadable": ImageUnreadableError,
    b"stub:no-card": NoCardDetectedError,
}
_MARKER_MAX_LENGTH = max(len(marker) for marker in FAILURE_MARKERS)

# The card of the contract's example (docs/AI/workflow/exemples-contrat-ocr).
SAMPLE_READING = CardReading(
    name="Funécire",
    set_code="TWM FR",
    set_number="036/167",
    language="fr",
    rarity="Common",
    confidence=0.94,
)


class StubEngine:
    """Fake engine: exercises the queue and the job lifecycle without any model.

    It does not decode the image: it only reads its first bytes, looking for a
    failure marker, and otherwise answers the same sample card every time. It waits
    `delay` seconds to simulate the inference time.
    """

    name = "stub"
    model_version = "stub"

    def __init__(
        self, delay: float = 0.0, sleep: Callable[[float], None] = time.sleep
    ) -> None:
        self._delay = delay
        self._sleep = sleep

    def load(self) -> None:
        """Nothing to load."""

    def predict(self, image: Path) -> CardReading:
        if self._delay > 0:
            self._sleep(self._delay)
        with image.open("rb") as file:
            head = file.read(_MARKER_MAX_LENGTH)
        for marker, failure in FAILURE_MARKERS.items():
            if head.startswith(marker):
                raise failure("Simulated failure")
        return SAMPLE_READING
