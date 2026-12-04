"""Qwen2.5-VL, loaded and run with Hugging Face transformers.

The only module that touches torch, transformers and Pillow. They are imported when
the model is loaded, not when this file is: with OCR_MODEL=stub, the worker and its
tests run without them (they are in requirements-qwen.txt, not requirements.txt).
"""

import io
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from app.inference.engine import (
    ImageUnreadableError,
    ModelLoadError,
    ModelUnavailableError,
)

# The configuration measured during the evaluation of the model
# (Models/Qwen_OCR/readme.md). 4-bit weights (bitsandbytes, "nf4"): the 7B model
# then fits in the 8 GB of a consumer GPU.
QUANTIZATION = "nf4"
DEVICE = "cuda"

# Size of the picture handed to the model, in pixels (a visual token covers 28 x 28).
# More pixels read the small print at the bottom of a card better, for more GPU
# memory and a longer inference.
IMAGE_MIN_PIXELS = 256 * 28 * 28
IMAGE_MAX_PIXELS = 1280 * 28 * 28

# The expected answer is about 60 tokens long: the bound stops one that loops.
MAX_NEW_TOKENS = 128

# Second attempt after an unusable answer: sampled, so that it differs from the first.
RETRY_TEMPERATURE = 0.3
RETRY_TOP_P = 0.9

# Reasons of a ModelLoadError: fixed texts, they are logged.
LIBRARIES_MISSING = "Model libraries are not installed (requirements-qwen.txt)"
NO_GPU = "No CUDA device available"
NOT_ENOUGH_GPU_MEMORY = "Not enough GPU memory to load the model"
MODEL_NOT_LOADABLE = "Model files not found or not a Qwen2.5-VL model"


@dataclass(frozen=True)
class Token:
    """One of the pieces of text the model wrote, one after the other."""

    # Where the piece ends in the text of the answer: it starts where the previous
    # one ends.
    end: int
    # Log of the probability the model gave it: 0 when it saw no other possible
    # piece, more and more negative as it hesitated.
    log_probability: float


@dataclass(frozen=True)
class Answer:
    """What the model wrote about an image, and how sure it was of each piece."""

    text: str
    tokens: tuple[Token, ...] = ()


class QwenModel:
    """A Qwen2.5-VL model on the GPU: one image and one instruction in, text out.

    `model` is a Hugging Face id (Qwen/Qwen2.5-VL-7B-Instruct) or the path of a
    folder holding the model. An id that is not in the local cache is downloaded by
    transformers, unless HF_HUB_OFFLINE=1.
    """

    def __init__(self, model: str) -> None:
        self._model_id = model
        # The libraries and what they loaded, untyped: none of them is installed
        # where the code is checked (CI), so mypy sees them as Any.
        self._torch: Any = None
        self._image: Any = None
        self._image_ops: Any = None
        self._model: Any = None
        self._processor: Any = None

    def load(self) -> None:
        """Loads the weights on the GPU. Raises ModelLoadError if it cannot."""
        try:
            import torch
            import transformers
            from PIL import Image, ImageOps
        except ImportError as error:
            raise ModelLoadError(LIBRARIES_MISSING) from error
        if not torch.cuda.is_available():
            raise ModelLoadError(NO_GPU)

        quantization = transformers.BitsAndBytesConfig(
            load_in_4bit=True,
            bnb_4bit_quant_type=QUANTIZATION,
            bnb_4bit_compute_dtype=torch.float16,
            bnb_4bit_use_double_quant=True,
        )
        try:
            model = transformers.Qwen2_5_VLForConditionalGeneration.from_pretrained(
                self._model_id, quantization_config=quantization, device_map=DEVICE
            )
            processor = transformers.AutoProcessor.from_pretrained(
                self._model_id,
                min_pixels=IMAGE_MIN_PIXELS,
                max_pixels=IMAGE_MAX_PIXELS,
            )
        except torch.cuda.OutOfMemoryError as error:
            raise ModelLoadError(NOT_ENOUGH_GPU_MEMORY) from error
        except (OSError, ValueError, ImportError) as error:
            # OSError: files not found (unknown id, empty folder, no network).
            # ValueError: not the expected architecture. ImportError: bitsandbytes
            # or accelerate, which transformers only imports at this point.
            raise ModelLoadError(MODEL_NOT_LOADABLE) from error
        model.eval()

        self._torch = torch
        self._image = Image
        self._image_ops = ImageOps
        self._model = model
        self._processor = processor

    def answer(self, image: Path, prompt: str, *, sample: bool = False) -> Answer:
        """Asks the model what `prompt` says about the image file.

        `sample` draws the answer instead of taking the most likely one. Raises
        ImageUnreadableError if the file is not a picture, ModelUnavailableError if
        the model is not loaded or the GPU is out of memory.
        """
        if self._model is None:
            raise ModelUnavailableError("Model is not loaded")
        picture = self._open(image)
        try:
            return self._generate(picture, prompt, sample)
        except self._torch.cuda.OutOfMemoryError as error:
            # What the failed inference had reserved is given back: the next job
            # starts from the memory of the weights alone.
            self._torch.cuda.empty_cache()
            raise ModelUnavailableError("GPU out of memory") from error

    def _open(self, image: Path) -> Any:
        # A failure of the volume (OSError) is not caught here: the picture may be
        # fine, and the job can be tried again.
        content = image.read_bytes()
        try:
            with self._image.open(io.BytesIO(content)) as picture:
                # A phone stores the orientation of a photo next to its pixels.
                return self._image_ops.exif_transpose(picture).convert("RGB")
        except Exception as error:
            # Pillow raises many types on a damaged or oversized file (OSError,
            # SyntaxError, ValueError, DecompressionBombError...).
            raise ImageUnreadableError("Image could not be decoded") from error

    def _generate(self, picture: Any, prompt: str, sample: bool) -> Answer:
        messages = [
            {
                "role": "user",
                "content": [{"type": "image"}, {"type": "text", "text": prompt}],
            }
        ]
        text = self._processor.apply_chat_template(
            messages, tokenize=False, add_generation_prompt=True
        )
        options: dict[str, Any] = {
            "max_new_tokens": MAX_NEW_TOKENS,
            "do_sample": sample,
            # The raw score of every token written: the confidence comes from them.
            "output_logits": True,
            "return_dict_in_generate": True,
        }
        if sample:
            options["temperature"] = RETRY_TEMPERATURE
            options["top_p"] = RETRY_TOP_P
        with self._torch.inference_mode():
            inputs = self._processor(
                text=[text], images=[picture], padding=True, return_tensors="pt"
            ).to(DEVICE)
            generated = self._model.generate(**inputs, **options)
            return self._read(generated, prompt_length=inputs["input_ids"].shape[1])

    def _read(self, generated: Any, prompt_length: int) -> Answer:  # pragma: no cover
        # Tensor code: it only runs with the real libraries, the tests marked
        # `model` cover it (tests/reference).
        torch = self._torch
        # The sequence starts with the prompt: only what follows was written.
        written = generated.sequences[0, prompt_length:]
        scores = torch.stack(generated.logits, dim=1)[0].float()
        log_probabilities = (
            torch.log_softmax(scores, dim=-1)
            .gather(1, written.unsqueeze(1))
            .squeeze(1)
            .tolist()
        )
        identifiers = written.tolist()
        # Decoded from the start each time: a letter with an accent may be split
        # over two tokens, and only makes sense with the one before.
        ends = [
            len(self._decode(identifiers[: count + 1]))
            for count in range(len(identifiers))
        ]
        return Answer(
            text=self._decode(identifiers),
            tokens=tuple(
                Token(end=end, log_probability=float(log_probability))
                for end, log_probability in zip(ends, log_probabilities, strict=True)
            ),
        )

    def _decode(self, identifiers: list[int]) -> str:  # pragma: no cover
        return str(
            self._processor.tokenizer.decode(
                identifiers,
                skip_special_tokens=True,
                clean_up_tokenization_spaces=False,
            )
        )
