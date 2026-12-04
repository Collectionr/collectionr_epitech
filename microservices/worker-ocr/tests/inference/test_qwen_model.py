"""The wrapper of the model, on doubles of torch, transformers and Pillow.

None of them is installed where these tests run. What they check is the wiring: what
is asked to the libraries, and what each of their failures becomes. The tensor code
itself only runs on the real model (tests/reference).
"""

import contextlib
import sys
from dataclasses import dataclass, field
from pathlib import Path
from types import ModuleType, SimpleNamespace
from typing import Any, BinaryIO, Self

import pytest

from app.inference import qwen_model
from app.inference.engine import (
    ImageUnreadableError,
    ModelLoadError,
    ModelUnavailableError,
)
from app.inference.qwen_model import Answer, QwenModel

MODEL = "Qwen/Qwen2.5-VL-7B-Instruct"
PROMPT = "Quelle est cette carte ?"
PROMPT_LENGTH = 7


class FakeOutOfMemoryError(RuntimeError):
    """Stands for torch.cuda.OutOfMemoryError."""


class FakePicture:
    def __init__(self) -> None:
        self.mode = "as stored"

    def __enter__(self) -> Self:
        return self

    def __exit__(self, *_: object) -> None:
        return None

    def convert(self, mode: str) -> Self:
        self.mode = mode
        return self


class FakeInputs(dict[str, Any]):
    device = "cpu"

    def to(self, device: str) -> Self:
        self.device = device
        return self


@dataclass
class FakeNetwork:
    evaluation_mode: bool = False
    # Options of every `generate` call, and what the next ones raise.
    generations: list[dict[str, Any]] = field(default_factory=list)
    failures: list[Exception] = field(default_factory=list)

    def eval(self) -> None:
        self.evaluation_mode = True

    def generate(self, **options: Any) -> str:
        self.generations.append(options)
        if self.failures:
            raise self.failures.pop(0)
        return "generated"


@dataclass
class FakeProcessor:
    messages: list[Any] = field(default_factory=list)
    pictures: list[FakePicture] = field(default_factory=list)
    inputs: list[FakeInputs] = field(default_factory=list)

    def apply_chat_template(
        self, messages: Any, *, tokenize: bool, add_generation_prompt: bool
    ) -> str:
        assert not tokenize
        assert add_generation_prompt
        self.messages.append(messages)
        return "<chat>"

    def __call__(
        self, *, text: list[str], images: list[FakePicture], **_: object
    ) -> FakeInputs:
        assert text == ["<chat>"]
        self.pictures.extend(images)
        self.inputs.append(
            FakeInputs(input_ids=SimpleNamespace(shape=(1, PROMPT_LENGTH)))
        )
        return self.inputs[-1]


@dataclass
class Libraries:
    """The doubles the wrapper imports, and what it asked them."""

    network: FakeNetwork = field(default_factory=FakeNetwork)
    processor: FakeProcessor = field(default_factory=FakeProcessor)
    gpu_available: bool = True
    # What loading the weights raises, if anything.
    load_failure: Exception | None = None
    # (model, options) of the two `from_pretrained` calls.
    network_load: tuple[str, dict[str, Any]] | None = None
    processor_load: tuple[str, dict[str, Any]] | None = None
    cache_emptied: int = 0

    def load_network(self, model: str, **options: Any) -> FakeNetwork:
        self.network_load = (model, options)
        if self.load_failure is not None:
            raise self.load_failure
        return self.network

    def load_processor(self, model: str, **options: Any) -> FakeProcessor:
        self.processor_load = (model, options)
        return self.processor

    def empty_cache(self) -> None:
        self.cache_emptied += 1


def fake_module(name: str, **attributes: object) -> ModuleType:
    module = ModuleType(name)
    vars(module).update(attributes)
    return module


def open_picture(stream: BinaryIO) -> FakePicture:
    """Pillow's Image.open: only a content starting with `picture` is one."""
    if not stream.read().startswith(b"picture"):
        raise OSError("cannot identify image file")
    return FakePicture()


@pytest.fixture
def libraries(monkeypatch: pytest.MonkeyPatch) -> Libraries:
    libraries = Libraries()
    torch = fake_module(
        "torch",
        float16="float16",
        inference_mode=contextlib.nullcontext,
        cuda=SimpleNamespace(
            is_available=lambda: libraries.gpu_available,
            OutOfMemoryError=FakeOutOfMemoryError,
            empty_cache=libraries.empty_cache,
        ),
    )
    transformers = fake_module(
        "transformers",
        BitsAndBytesConfig=lambda **options: options,
        Qwen2_5_VLForConditionalGeneration=SimpleNamespace(
            from_pretrained=libraries.load_network
        ),
        AutoProcessor=SimpleNamespace(from_pretrained=libraries.load_processor),
    )
    pillow = fake_module(
        "PIL",
        Image=SimpleNamespace(open=open_picture),
        ImageOps=SimpleNamespace(exif_transpose=lambda picture: picture),
    )
    for module in (torch, transformers, pillow):
        monkeypatch.setitem(sys.modules, module.__name__, module)
    # The tensors of a real generation are not doubled: what `generate` returned
    # and the length of the prompt are written in the answer instead.
    monkeypatch.setattr(
        QwenModel,
        "_read",
        lambda self, generated, prompt_length: Answer(f"{generated}:{prompt_length}"),
    )
    return libraries


@pytest.fixture
def image(tmp_path: Path) -> Path:
    file = tmp_path / "input.jpg"
    file.write_bytes(b"picture of a card")
    return file


@pytest.fixture
def model(libraries: Libraries) -> QwenModel:
    loaded = QwenModel(MODEL)
    loaded.load()
    return loaded


def test_load_puts_the_evaluated_configuration_on_the_gpu(libraries: Libraries) -> None:
    QwenModel(MODEL).load()

    assert libraries.network_load == (
        MODEL,
        {
            "quantization_config": {
                "load_in_4bit": True,
                "bnb_4bit_quant_type": "nf4",
                "bnb_4bit_compute_dtype": "float16",
                "bnb_4bit_use_double_quant": True,
            },
            "device_map": "cuda",
        },
    )
    assert libraries.processor_load == (
        MODEL,
        {"min_pixels": 256 * 28 * 28, "max_pixels": 1280 * 28 * 28},
    )
    assert libraries.network.evaluation_mode


@pytest.mark.parametrize("library", ["torch", "transformers", "PIL"])
def test_a_missing_library_prevents_the_load(
    libraries: Libraries, monkeypatch: pytest.MonkeyPatch, library: str
) -> None:
    # None in sys.modules: importing it fails, as if it were not installed.
    monkeypatch.setitem(sys.modules, library, None)

    with pytest.raises(ModelLoadError) as error:
        QwenModel(MODEL).load()

    assert error.value.reason == qwen_model.LIBRARIES_MISSING
    assert isinstance(error.value.__cause__, ImportError)
    assert libraries.network_load is None


def test_a_machine_without_gpu_prevents_the_load(libraries: Libraries) -> None:
    libraries.gpu_available = False

    with pytest.raises(ModelLoadError) as error:
        QwenModel(MODEL).load()

    assert error.value.reason == qwen_model.NO_GPU
    assert libraries.network_load is None


@pytest.mark.parametrize(
    ("failure", "reason"),
    [
        (OSError("Qwen/Unknown is not a local folder"), qwen_model.MODEL_NOT_LOADABLE),
        (ValueError("Unrecognized configuration class"), qwen_model.MODEL_NOT_LOADABLE),
        (ImportError("bitsandbytes is required"), qwen_model.MODEL_NOT_LOADABLE),
        (
            FakeOutOfMemoryError("CUDA out of memory"),
            qwen_model.NOT_ENOUGH_GPU_MEMORY,
        ),
    ],
)
def test_weights_that_cannot_be_loaded_prevent_the_load(
    libraries: Libraries, image: Path, failure: Exception, reason: str
) -> None:
    libraries.load_failure = failure
    model = QwenModel(MODEL)

    with pytest.raises(ModelLoadError) as error:
        model.load()

    assert error.value.reason == reason
    assert error.value.__cause__ is failure
    # Still not loaded: a question is refused, not sent to half a model.
    with pytest.raises(ModelUnavailableError):
        model.answer(image, PROMPT)


def test_a_model_that_was_not_loaded_cannot_answer(image: Path) -> None:
    with pytest.raises(ModelUnavailableError):
        QwenModel(MODEL).answer(image, PROMPT)


def test_answer_shows_the_picture_and_the_prompt_to_the_model(
    libraries: Libraries, model: QwenModel, image: Path
) -> None:
    answer = model.answer(image, PROMPT)

    assert answer == Answer(f"generated:{PROMPT_LENGTH}")
    assert libraries.processor.messages == [
        [
            {
                "role": "user",
                "content": [{"type": "image"}, {"type": "text", "text": PROMPT}],
            }
        ]
    ]
    [picture] = libraries.processor.pictures
    assert picture.mode == "RGB"
    [inputs] = libraries.processor.inputs
    assert inputs.device == "cuda"
    # The most likely answer, with the score of every token for the confidence.
    [options] = libraries.network.generations
    assert options == {
        "input_ids": inputs["input_ids"],
        "max_new_tokens": 128,
        "do_sample": False,
        "output_logits": True,
        "return_dict_in_generate": True,
    }


def test_a_sampled_answer_is_drawn_close_to_the_most_likely_one(
    libraries: Libraries, model: QwenModel, image: Path
) -> None:
    model.answer(image, PROMPT, sample=True)

    [options] = libraries.network.generations
    assert options["do_sample"] is True
    assert options["temperature"] == 0.3
    assert options["top_p"] == 0.9
    assert options["output_logits"] is True


@pytest.mark.parametrize("content", [b"", b"not a picture", b"\xff\xd8\xff\xe0 cut"])
def test_a_file_that_is_not_a_picture_is_unreadable(
    libraries: Libraries, model: QwenModel, image: Path, content: bytes
) -> None:
    image.write_bytes(content)

    with pytest.raises(ImageUnreadableError):
        model.answer(image, PROMPT)

    assert libraries.network.generations == []


def test_a_file_the_volume_cannot_give_is_not_called_unreadable(
    model: QwenModel, image: Path
) -> None:
    image.unlink()

    # Not ImageUnreadableError: the picture may be fine, the job can be tried again.
    with pytest.raises(FileNotFoundError):
        model.answer(image, PROMPT)


def test_a_gpu_out_of_memory_makes_the_model_unavailable_for_this_job_only(
    libraries: Libraries, model: QwenModel, image: Path
) -> None:
    libraries.network.failures.append(FakeOutOfMemoryError("CUDA out of memory"))

    with pytest.raises(ModelUnavailableError):
        model.answer(image, PROMPT)

    assert libraries.cache_emptied == 1
    assert model.answer(image, PROMPT) == Answer(f"generated:{PROMPT_LENGTH}")


def test_another_failure_of_the_generation_is_passed_on(
    libraries: Libraries, model: QwenModel, image: Path
) -> None:
    libraries.network.failures.append(RuntimeError("CUDA error: device-side assert"))

    with pytest.raises(RuntimeError):
        model.answer(image, PROMPT)

    assert libraries.cache_emptied == 0
