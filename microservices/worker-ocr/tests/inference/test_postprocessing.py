import json
import math

import pytest

from app.inference.engine import CardReading, NoCardDetectedError
from app.inference.postprocessing import SET_CODE_MIN_PROBABILITY, read_card
from app.inference.prompt import CARD_PROMPT
from app.inference.qwen_model import Answer, Token
from app.jobs.models import CardResult

# The card of the contract's example, as the model writes it.
FUNECIRE = (
    '{"card": true, "name": "Funécire", "set_code": "TWM FR", '
    '"set_number": "036/167", "language": "fr"}'
)


def written(text: str, doubts: dict[str, float] | None = None) -> Answer:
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
    )


def card(**fields: object) -> Answer:
    """The answer of the model for a card with these fields."""
    return written(json.dumps({"card": True, **fields}, ensure_ascii=False))


def read(answer: Answer) -> CardReading:
    reading = read_card(answer)
    assert reading is not None
    return reading


def test_the_fields_of_the_card_are_read() -> None:
    assert read(written(FUNECIRE)) == CardReading(
        name="Funécire",
        set_code="TWM FR",
        set_number="036/167",
        language="fr",
        rarity=None,
        confidence=1.0,
    )


def test_the_reading_is_a_result_the_contract_accepts() -> None:
    reading = read(written(FUNECIRE))

    result = CardResult(
        name=reading.name,
        set_code=reading.set_code,
        set_number=reading.set_number,
        language=reading.language,
        rarity=reading.rarity,
        confidence=reading.confidence,
        model_version="qwen2.5-vl-7b-instruct-nf4-1",
        processing_ms=4200,
    )

    assert result.set_number == "036/167"


@pytest.mark.parametrize(
    "text",
    [
        f"```json\n{FUNECIRE}\n```",
        f"```\n{FUNECIRE}\n```",
        f"Voici la carte :\n{FUNECIRE}\nJ'espère que cela aide.",
        f"\n  {FUNECIRE}  \n",
    ],
)
def test_the_json_is_found_inside_what_the_model_wraps_it_in(text: str) -> None:
    assert read(written(text)).name == "Funécire"


@pytest.mark.parametrize(
    "text",
    [
        "",
        "Je ne peux pas lire cette carte.",
        '{"card": true, "name": "Funécire", "set_code": "TW',
        "!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!",
        "{}",
        '["Funécire", "036/167"]',
        '"Funécire"',
        '{"card": true}',
        '{"hp": 60, "types": ["Feu"]}',
        "[" * 5000,
    ],
)
def test_an_answer_that_is_not_the_json_asked_for_is_no_reading(text: str) -> None:
    assert read_card(written(text)) is None


def test_a_picture_without_a_card_is_reported() -> None:
    with pytest.raises(NoCardDetectedError):
        read_card(written('{"card": false}'))


def test_a_card_whose_fields_are_all_unread_is_still_a_reading() -> None:
    # Contract §5.3: a result with null everywhere, the backend calls it unidentified.
    reading = read(card(name=None, set_code=None, set_number=None, language=None))

    assert reading == CardReading(confidence=0.0)


@pytest.mark.parametrize(
    "value", [None, "", "  ", "null", "Null", "N/A", "inconnu", "illisible", "?", "..."]
)
def test_a_field_the_model_says_it_did_not_read_is_none(value: object) -> None:
    reading = read(card(name=value, set_code=value, set_number=value, language=value))

    assert reading == CardReading(confidence=0.0)


@pytest.mark.parametrize("value", [36, 36.5, True, ["Funécire"], {"fr": "Funécire"}])
def test_a_field_that_is_not_a_text_is_none(value: object) -> None:
    reading = read(card(name=value, set_code=value, set_number=value, language=value))

    assert reading == CardReading(confidence=0.0)


def test_the_text_read_is_cleaned() -> None:
    reading = read(card(name="  Arcanin\n de​  Hisui\t", set_number="100/167"))

    assert reading.name == "Arcanin de Hisui"


@pytest.mark.parametrize("name", ["x" * 101, "0404", "---"])
def test_a_name_that_cannot_be_one_is_none(name: str) -> None:
    assert read(card(name=name, set_number="036/167")).name is None


@pytest.mark.parametrize(
    ("written_number", "number"),
    [
        ("036/167", "036/167"),
        ("201/165", "201/165"),
        ("TG03/TG30", "TG03/TG30"),
        ("GG05/GG70", "GG05/GG70"),
        ("SV001/SV122", "SV001/SV122"),
        ("SWSH123", "SWSH123"),
        ("SVP 045", "SVP 045"),
        ("tg03/tg30", "TG03/TG30"),
        ("036 / 167", "036/167"),
        (" 036/167 ", "036/167"),
    ],
)
def test_a_card_number_is_kept_as_printed(written_number: str, number: str) -> None:
    assert read(card(name="Funécire", set_number=written_number)).set_number == number


@pytest.mark.parametrize(
    "written_number",
    [
        # Four digits in a row: a Pokédex number, or a number read wrong.
        "0059",
        "N° 0404",
        "0404/167",
        # No slash and no letter: HP, damage, or half a number.
        "128",
        "90",
        "PV 90",
        "HP90",
        "036 167",
        "036/",
        "/167",
        "036/167/2",
        "trente-six",
        "1" * 21,
    ],
)
def test_what_cannot_be_a_card_number_is_none(written_number: str) -> None:
    reading = read(card(name="Funécire", set_number=written_number))

    assert reading.set_number is None
    assert reading.name == "Funécire"


@pytest.mark.parametrize(
    ("written_code", "code"),
    [
        ("TWM FR", "TWM FR"),
        ("twm fr", "TWM FR"),
        ("TWMFR", "TWMFR"),
        ("PAL", "PAL"),
        ("SV3PT5 EN", "SV3PT5 EN"),
    ],
)
def test_a_set_code_is_kept_as_printed(written_code: str, code: str) -> None:
    reading = read(card(name="Funécire", set_code=written_code, set_number="036/167"))

    assert reading.set_code == code


@pytest.mark.parametrize(
    "written_code",
    [
        "Mascarade Crépusculaire",
        "T",
        # The language printed next to the code, read without the code.
        "FR",
        "TWM-FR-2024",
        "TWM FRA",
        "©2024",
        "x" * 21,
    ],
)
def test_what_cannot_be_a_set_code_is_none(written_code: str) -> None:
    reading = read(card(name="Funécire", set_code=written_code, set_number="036/167"))

    assert reading.set_code is None


@pytest.mark.parametrize(
    ("written_code", "written_number"),
    [("TG03", "TG03/TG30"), ("TG30", "TG03/TG30"), ("tg03", "TG03 / TG30")],
)
def test_a_piece_of_the_number_is_not_a_set_code(
    written_code: str, written_number: str
) -> None:
    # What the model answers for a card that prints no set code.
    reading = read(
        card(name="Octillery", set_code=written_code, set_number=written_number)
    )

    assert reading.set_code is None
    assert reading.set_number == "TG03/TG30"


@pytest.mark.parametrize(
    ("written_language", "language"),
    [
        ("fr", "fr"),
        ("en", "en"),
        ("FR", "fr"),
        (" Français ", "fr"),
        ("English", "en"),
        ("de", None),
        ("japonais", None),
        ("fr-FR", None),
    ],
)
def test_the_language_is_one_of_the_contract(
    written_language: str, language: str | None
) -> None:
    assert read(card(name="Funécire", language=written_language)).language == language


def test_a_rarity_the_model_adds_is_not_kept() -> None:
    # It is not asked for: the model makes it up (README, « Limites connues »).
    reading = read(card(name="Funécire", set_number="036/167", rarity="Double Rare"))

    assert reading.rarity is None


def test_the_prompt_asks_for_the_fields_that_are_read() -> None:
    for field in ("card", "name", "set_code", "set_number", "language"):
        assert f'"{field}"' in CARD_PROMPT
    assert "rarity" not in CARD_PROMPT


def test_the_confidence_is_the_probability_of_the_name_and_of_the_number() -> None:
    answer = written(FUNECIRE, doubts={"Funécire": 0.9, "036/167": 0.8})

    assert read(answer).confidence == pytest.approx(0.72)


def test_a_doubt_on_another_field_does_not_lower_the_confidence() -> None:
    answer = written(FUNECIRE, doubts={"TWM FR": 0.2, '"fr"': 0.3, "true": 0.5})

    assert read(answer).confidence == 1.0


@pytest.mark.parametrize(
    ("probability", "code"),
    [(1.0, "TWM FR"), (SET_CODE_MIN_PROBABILITY, "TWM FR"), (0.49, None), (0.02, None)],
)
def test_a_set_code_the_model_was_not_sure_of_is_dropped(
    probability: float, code: str | None
) -> None:
    # A code it makes up: the model gives it a low probability (README).
    reading = read(written(FUNECIRE, doubts={"TWM FR": probability}))

    assert reading.set_code == code
    # The rest of the card is kept, and it is as sure as before.
    assert reading.name == "Funécire"
    assert reading.set_number == "036/167"
    assert reading.confidence == 1.0


def test_a_set_code_is_dropped_when_the_probabilities_are_not_known() -> None:
    assert read(Answer(text=FUNECIRE)).set_code is None


def test_a_doubt_on_where_a_value_ends_lowers_the_confidence() -> None:
    # The closing quote: the model could have written more digits.
    answer = written(FUNECIRE, doubts={'", "language"': 0.6})

    assert read(answer).confidence == pytest.approx(0.6)


def test_a_field_that_was_refused_does_not_count_in_the_confidence() -> None:
    text = FUNECIRE.replace("036/167", "0059")
    answer = written(text, doubts={"Funécire": 0.9, "0059": 0.1})

    reading = read(answer)

    assert reading.set_number is None
    assert reading.confidence == pytest.approx(0.9)


def test_the_confidence_is_zero_without_a_name_nor_a_number() -> None:
    reading = read(card(name=None, set_code="TWM FR", set_number=None, language="fr"))

    assert reading.set_code == "TWM FR"
    assert reading.confidence == 0.0


def test_the_confidence_is_zero_when_the_probabilities_are_not_known() -> None:
    assert read(Answer(text=FUNECIRE)).confidence == 0.0


def test_a_letter_split_over_two_tokens_counts_for_both() -> None:
    # An accented letter written in two tokens: the text only grows with the first,
    # the second one ends where it starts.
    text = '{"name": "Évoli", "set_number": "135/167"}'
    letter = text.index("É")
    tokens = [
        Token(end=position + 1, log_probability=0.0) for position in range(len(text))
    ]
    tokens[letter] = Token(end=letter + 1, log_probability=math.log(0.5))
    tokens.insert(letter + 1, Token(end=letter + 1, log_probability=math.log(0.5)))

    reading = read(Answer(text=text, tokens=tuple(tokens)))

    assert reading.name == "Évoli"
    assert reading.confidence == pytest.approx(0.25)


def test_the_confidence_never_exceeds_one() -> None:
    tokens = tuple(
        Token(end=position + 1, log_probability=1e-9)
        for position in range(len(FUNECIRE))
    )

    assert read(Answer(text=FUNECIRE, tokens=tokens)).confidence == 1.0
