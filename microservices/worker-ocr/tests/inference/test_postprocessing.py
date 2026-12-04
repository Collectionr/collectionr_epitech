import math

import pytest

from app.inference.engine import CardReading, NoCardDetectedError
from app.inference.postprocessing import (
    SET_CODE_MIN_PROBABILITY,
    Card,
    CardBox,
    Name,
    SmallPrint,
    read_card,
    read_name,
    read_small_print,
    reading_of,
)
from app.inference.prompt import CARD_PROMPT, NAME_PROMPT, SMALL_PRINT_PROMPT
from app.inference.qwen_model import Answer, Token
from app.jobs.models import CardResult
from tests.inference.answers import said, written

# The card of the contract's example, as the model writes it: on the whole picture,
# then on its bottom enlarged.
FUNECIRE = (
    '{"card": true, "name": "Funécire", "language": "fr", '
    '"bbox_2d": [100, 140, 900, 1260]}'
)
FUNECIRE_SMALL_PRINT = '{"set_code": "TWM FR", "set_number": "036/167"}'


def card(**fields: object) -> Card:
    """What is read of the first answer of the model, for a card with these fields."""
    read = read_card(said({"card": True, **fields}))
    assert read is not None
    return read


def small_print(**fields: object) -> SmallPrint:
    return read_small_print(said(fields))


def edges(box: CardBox | None) -> tuple[float, float, float, float]:
    assert box is not None
    return (box.left, box.top, box.right, box.bottom)


# --- The whole picture: which card it is, and where ---------------------------------


def test_the_card_is_read_on_the_whole_picture() -> None:
    read = read_card(written(FUNECIRE))

    assert read is not None
    assert read.name == "Funécire"
    assert read.language == "fr"
    assert read.name_probability == 1.0
    assert edges(read.box) == pytest.approx((0.1, 0.1, 0.9, 0.9))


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
    read = read_card(written(text))

    assert read is not None
    assert read.name == "Funécire"


@pytest.mark.parametrize(
    "text",
    [
        "",
        "Je ne peux pas lire cette carte.",
        '{"card": true, "name": "Funécire", "langu',
        "!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!",
        "{}",
        '["Funécire", "fr"]',
        '"Funécire"',
        '{"card": true}',
        '{"hp": 60, "types": ["Feu"]}',
        # The box alone does not say which card it is.
        '{"card": true, "bbox_2d": [100, 140, 900, 1260]}',
        "[" * 5000,
    ],
)
def test_an_answer_that_is_not_the_json_asked_for_is_no_card(text: str) -> None:
    assert read_card(written(text)) is None


def test_a_picture_without_a_card_is_reported() -> None:
    with pytest.raises(NoCardDetectedError):
        read_card(written('{"card": false}'))


def test_a_card_whose_fields_are_all_unread_is_still_a_card() -> None:
    # Contract §5.3: a result with null everywhere, the backend calls it unidentified.
    assert card(name=None, language=None, bbox_2d=None) == Card()


@pytest.mark.parametrize(
    "value", [None, "", "  ", "null", "Null", "N/A", "inconnu", "illisible", "?", "..."]
)
def test_a_field_the_model_says_it_did_not_read_is_none(value: object) -> None:
    assert card(name=value, language=value) == Card()
    assert small_print(set_code=value, set_number=value) == SmallPrint()
    assert read_name(said({"name": value})) == Name()


@pytest.mark.parametrize("value", [36, 36.5, True, ["Funécire"], {"fr": "Funécire"}])
def test_a_field_that_is_not_a_text_is_none(value: object) -> None:
    assert card(name=value, language=value) == Card()
    assert small_print(set_code=value, set_number=value) == SmallPrint()
    assert read_name(said({"name": value})) == Name()


def test_the_text_read_is_cleaned() -> None:
    assert card(name="  Arcanin\n de​  Hisui\t").name == "Arcanin de Hisui"


@pytest.mark.parametrize("name", ["x" * 101, "0404", "---"])
def test_a_name_that_cannot_be_one_is_none(name: str) -> None:
    read = card(name=name, language="fr")

    assert read.name is None
    assert read.name_probability == 0.0
    assert read.language == "fr"


@pytest.mark.parametrize(
    ("written_name", "name"),
    [
        ("NoctaliVMAX", "Noctali VMAX"),
        ("MewtwoVSTAR", "Mewtwo VSTAR"),
        ("PikachuV", "Pikachu V"),
        ("ReshiramGX", "Reshiram GX"),
        ("DracaufeuEX", "Dracaufeu EX"),
        ("MewV-UNION", "Mew V-UNION"),
    ],
)
def test_the_mark_read_stuck_to_the_name_is_set_apart(
    written_name: str, name: str
) -> None:
    # The mark is printed in a type of its own, right after the name.
    assert card(name=written_name).name == name
    assert read_name(said({"name": written_name})).name == name


@pytest.mark.parametrize(
    "name",
    [
        "Noctali VMAX",
        "Pikachu ex",
        "Mewtwo-EX",
        # Capitals all along: nothing says where a mark would start.
        "MEW",
        "V",
        "Évoli",
        "Arcanin de Hisui",
    ],
)
def test_a_name_written_as_printed_is_kept(name: str) -> None:
    assert card(name=name).name == name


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
    assert card(name="Funécire", language=written_language).language == language


def test_the_probability_of_the_name_is_that_of_what_the_model_wrote() -> None:
    answer = written(FUNECIRE, doubts={"Funécire": 0.9})

    read = read_card(answer)

    assert read is not None
    assert read.name_probability == pytest.approx(0.9)


def test_a_doubt_on_another_field_does_not_lower_the_probability_of_the_name() -> None:
    answer = written(FUNECIRE, doubts={'"fr"': 0.3, "true": 0.5, "100": 0.2})

    read = read_card(answer)

    assert read is not None
    assert read.name_probability == 1.0


def test_a_doubt_on_where_a_value_ends_lowers_its_probability() -> None:
    # The closing quote: the model could have written more letters.
    answer = written(FUNECIRE, doubts={'", "language"': 0.6})

    read = read_card(answer)

    assert read is not None
    assert read.name_probability == pytest.approx(0.6)


def test_a_probability_is_zero_when_it_is_not_known() -> None:
    read = read_card(Answer(text=FUNECIRE))

    assert read is not None
    assert read.name == "Funécire"
    assert read.name_probability == 0.0


def test_a_letter_split_over_two_tokens_counts_for_both() -> None:
    # An accented letter written in two tokens: the text only grows with the first,
    # the second one ends where it starts.
    text = '{"name": "Évoli", "language": "fr"}'
    letter = text.index("É")
    tokens = [
        Token(end=position + 1, log_probability=0.0) for position in range(len(text))
    ]
    tokens[letter] = Token(end=letter + 1, log_probability=math.log(0.5))
    tokens.insert(letter + 1, Token(end=letter + 1, log_probability=math.log(0.5)))

    read = read_card(Answer(text=text, tokens=tuple(tokens)))

    assert read is not None
    assert read.name == "Évoli"
    assert read.name_probability == pytest.approx(0.25)


def test_a_probability_never_exceeds_one() -> None:
    tokens = tuple(
        Token(end=position + 1, log_probability=1e-9)
        for position in range(len(FUNECIRE))
    )

    read = read_card(Answer(text=FUNECIRE, tokens=tokens))

    assert read is not None
    assert read.name_probability == 1.0


# --- Where the card is ---------------------------------------------------------------


def test_the_box_is_given_in_shares_of_the_picture_the_model_saw() -> None:
    answer = said(
        {"card": True, "name": "Funécire", "bbox_2d": [84, 287, 756, 861]},
        picture_size=(840, 1148),
    )

    read = read_card(answer)

    assert read is not None
    assert edges(read.box) == pytest.approx((0.1, 0.25, 0.9, 0.75))


def test_a_box_taller_than_wide_is_that_of_an_upright_card() -> None:
    box = card(name="Funécire", bbox_2d=[100, 140, 900, 1260]).box

    assert box is not None
    assert not box.on_its_side


def test_a_box_wider_than_tall_is_that_of_a_card_on_its_side() -> None:
    # In pixels: on this very wide photo, the box is the taller one in shares.
    answer = said(
        {"card": True, "name": "Mimigal", "bbox_2d": [1000, 100, 1900, 900]},
        picture_size=(3000, 1000),
    )

    read = read_card(answer)

    assert read is not None
    assert read.box is not None
    assert read.box.on_its_side
    assert edges(read.box) == pytest.approx((1 / 3, 0.1, 1.9 / 3, 0.9))


def test_the_corners_of_the_box_may_come_in_any_order() -> None:
    box = card(name="Funécire", bbox_2d=[900, 1260, 100, 140]).box

    assert edges(box) == pytest.approx((0.1, 0.1, 0.9, 0.9))


def test_a_box_that_overflows_the_picture_is_cut_at_its_edges() -> None:
    box = card(name="Funécire", bbox_2d=[-40, 140, 1300, 1500.5]).box

    assert edges(box) == pytest.approx((0.0, 0.1, 1.0, 1.0))


@pytest.mark.parametrize(
    "box",
    [
        None,
        "100, 140, 900, 1260",
        [100, 140, 900],
        [100, 140, 900, 1260, 5],
        [100, 140, 900, "1260"],
        [True, False, True, True],
        {"x1": 100, "y1": 140, "x2": 900, "y2": 1260},
        # A dot, a line, a stamp: not a card.
        [500, 700, 500, 700],
        [100, 700, 900, 700],
        [480, 680, 520, 720],
        # Outside the picture.
        [1200, 140, 1900, 1260],
    ],
)
def test_what_cannot_be_the_box_of_a_card_is_none(box: object) -> None:
    read = card(name="Funécire", bbox_2d=box)

    assert read.box is None
    assert read.name == "Funécire"


@pytest.mark.parametrize("corner", ["Infinity", "-Infinity", "NaN"])
def test_a_box_with_a_corner_that_is_no_number_is_none(corner: str) -> None:
    text = f'{{"card": true, "name": "Funécire", "bbox_2d": [100, 140, {corner}, 900]}}'

    read = read_card(written(text))

    assert read is not None
    assert read.box is None


@pytest.mark.parametrize("picture_size", [None, (0, 1400), (1000, 0)])
def test_a_box_means_nothing_without_the_size_of_the_picture(
    picture_size: tuple[int, int] | None,
) -> None:
    read = read_card(written(FUNECIRE, picture_size=picture_size))

    assert read is not None
    assert read.box is None


# --- The top of the card: its name again ---------------------------------------------


def test_the_name_is_read_on_the_top_of_the_card() -> None:
    answer = written('{"name": "Funécire"}', doubts={"Funécire": 0.8})

    read = read_name(answer)

    assert read.name == "Funécire"
    assert read.probability == pytest.approx(0.8)


@pytest.mark.parametrize("text", ["", "Funécire", '{"name": "Funé', "{}", '{"hp": 60}'])
def test_a_name_that_was_not_read_again_is_empty(text: str) -> None:
    assert read_name(written(text)) == Name()


# --- The bottom of the card: its number and its set code -----------------------------


def test_the_number_and_the_set_code_are_read_on_the_bottom_of_the_card() -> None:
    assert read_small_print(written(FUNECIRE_SMALL_PRINT)) == SmallPrint(
        set_number="036/167", set_code="TWM FR", number_probability=1.0
    )


@pytest.mark.parametrize(
    "text",
    [
        "",
        "Je ne lis rien.",
        '{"set_code": "TWM FR", "set_num',
        "{}",
        '["TWM FR", "036/167"]',
        "[" * 5000,
    ],
)
def test_an_answer_that_is_not_the_json_asked_for_is_no_small_print(text: str) -> None:
    # Not asked again: the fields stay empty, the card is still the one read.
    assert read_small_print(written(text)) == SmallPrint()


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
    assert small_print(set_number=written_number).set_number == number


@pytest.mark.parametrize(
    ("written_number", "number"),
    [
        # The rarity of a Japanese card, printed right after its number.
        ("066/064 AR", "066/064"),
        ("TG03/TG30 ★", "TG03/TG30"),
        ("TWM FR 036/167", "036/167"),
        ("N° 100 / 167", "100/167"),
    ],
)
def test_a_card_number_is_found_inside_what_the_model_copied_around_it(
    written_number: str, number: str
) -> None:
    assert small_print(set_number=written_number).set_number == number


@pytest.mark.parametrize(
    "written_number",
    [
        # Four digits in a row: a Pokédex number, or a number read wrong.
        "0059",
        "N° 0404",
        "0404/167",
        "036/1670",
        # No slash and no letter: HP, damage, or half a number.
        "128",
        "90",
        "PV 90",
        "HP90",
        "036 167",
        "036/",
        "/167",
        # More than two numbers: which ones are the number cannot be told.
        "036/167/2",
        "s12a/189/172",
        "036/167 100/167",
        "trente-six",
        "1" * 21,
    ],
)
def test_what_cannot_be_a_card_number_is_none(written_number: str) -> None:
    read = small_print(set_code="TWM FR", set_number=written_number)

    assert read.set_number is None
    assert read.number_probability == 0.0
    assert read.set_code == "TWM FR"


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
    assert small_print(set_code=written_code, set_number="036/167").set_code == code


@pytest.mark.parametrize(
    "written_code",
    [
        "Mascarade Crépusculaire",
        "T",
        # The regulation mark printed next to the number.
        "E",
        # The language printed next to the code, read without the code.
        "FR",
        "TWM-FR-2024",
        "TWM FRA",
        "©2024",
        "x" * 21,
    ],
)
def test_what_cannot_be_a_set_code_is_none(written_code: str) -> None:
    read = small_print(set_code=written_code, set_number="036/167")

    assert read.set_code is None
    assert read.set_number == "036/167"


@pytest.mark.parametrize(
    ("written_code", "written_number"),
    [("TG03", "TG03/TG30"), ("TG30", "TG03/TG30"), ("tg03", "TG03 / TG30")],
)
def test_a_piece_of_the_number_is_not_a_set_code(
    written_code: str, written_number: str
) -> None:
    # What the model answers for a card that prints no set code.
    read = small_print(set_code=written_code, set_number=written_number)

    assert read.set_code is None
    assert read.set_number == "TG03/TG30"


@pytest.mark.parametrize(
    ("probability", "code"),
    [(1.0, "TWM FR"), (SET_CODE_MIN_PROBABILITY, "TWM FR"), (0.49, None), (0.02, None)],
)
def test_a_set_code_the_model_was_not_sure_of_is_dropped(
    probability: float, code: str | None
) -> None:
    # A code it makes up: the model gives it a low probability (README).
    read = read_small_print(
        written(FUNECIRE_SMALL_PRINT, doubts={"TWM FR": probability})
    )

    assert read.set_code == code
    # The number is kept, and it is as sure as before.
    assert read.set_number == "036/167"
    assert read.number_probability == 1.0


def test_a_set_code_is_dropped_when_the_probabilities_are_not_known() -> None:
    read = read_small_print(Answer(text=FUNECIRE_SMALL_PRINT))

    assert read == SmallPrint(set_number="036/167")


def test_the_probability_of_the_number_is_that_of_what_the_model_wrote() -> None:
    # All of it: the rarity it copied after the number too.
    text = '{"set_code": null, "set_number": "066/064 AR"}'

    read = read_small_print(written(text, doubts={"066": 0.8, " AR": 0.5}))

    assert read.set_number == "066/064"
    assert read.number_probability == pytest.approx(0.4)


# --- The reading of the contract -----------------------------------------------------


def test_the_reading_gathers_what_each_look_told() -> None:
    reading = reading_of(
        Card(name="Funécire", language="fr", name_probability=1.0),
        SmallPrint(set_number="036/167", set_code="TWM FR", number_probability=1.0),
    )

    assert reading == CardReading(
        name="Funécire",
        set_code="TWM FR",
        set_number="036/167",
        language="fr",
        rarity=None,
        confidence=1.0,
    )


@pytest.mark.parametrize(
    "name", ["ヘルガー", "ソルロック", "リザードンex", "火暴兽", "피카츄"]
)
def test_a_card_whose_name_is_not_in_latin_letters_has_no_language(name: str) -> None:
    # The model says "fr" of a Japanese card: it was given two languages to choose
    # from. The contract has null for any other.
    reading = reading_of(
        Card(name=name, language="fr", name_probability=0.9), SmallPrint()
    )

    assert reading.name == name
    assert reading.language is None


@pytest.mark.parametrize("name", ["Funécire", "Évoli", "Pikachu ex", None])
def test_the_language_the_model_gave_is_kept_otherwise(name: str | None) -> None:
    reading = reading_of(Card(name=name, language="en"), SmallPrint())

    assert reading.language == "en"


def test_the_reading_is_a_result_the_contract_accepts() -> None:
    reading = reading_of(
        Card(name="Funécire", language="fr", name_probability=0.9877),
        SmallPrint(set_number="036/167", set_code="TWM FR", number_probability=0.9),
    )

    result = CardResult(
        name=reading.name,
        set_code=reading.set_code,
        set_number=reading.set_number,
        language=reading.language,
        rarity=reading.rarity,
        confidence=reading.confidence,
        model_version="qwen2.5-vl-7b-instruct-nf4-2",
        processing_ms=7800,
    )

    assert result.set_number == "036/167"
    assert result.confidence == 0.8889


def test_the_confidence_is_the_probability_of_the_name_and_of_the_number() -> None:
    reading = reading_of(
        Card(name="Funécire", name_probability=0.9),
        SmallPrint(set_number="036/167", number_probability=0.8),
    )

    assert reading.confidence == pytest.approx(0.72)


def test_a_field_that_was_not_read_does_not_count_in_the_confidence() -> None:
    name_only = reading_of(Card(name="Funécire", name_probability=0.9), SmallPrint())
    number_only = reading_of(
        Card(), SmallPrint(set_number="036/167", number_probability=0.8)
    )

    assert name_only.confidence == pytest.approx(0.9)
    assert number_only.confidence == pytest.approx(0.8)


def test_the_confidence_is_zero_without_a_name_nor_a_number() -> None:
    reading = reading_of(Card(language="fr"), SmallPrint(set_code="TWM FR"))

    assert reading == CardReading(set_code="TWM FR", language="fr", confidence=0.0)


def test_the_confidence_is_zero_when_the_probabilities_are_not_known() -> None:
    reading = reading_of(Card(name="Funécire"), SmallPrint(set_number="036/167"))

    assert reading.confidence == 0.0


# --- The prompts ---------------------------------------------------------------------


def test_the_prompts_ask_for_the_fields_that_are_read() -> None:
    for field in ("card", "name", "language", "bbox_2d"):
        assert f'"{field}"' in CARD_PROMPT
    for field in ("set_code", "set_number"):
        assert f'"{field}"' in SMALL_PRINT_PROMPT
        # Asked where they can be read, and nowhere else.
        assert field not in CARD_PROMPT
    assert '"name"' in NAME_PROMPT
    for prompt in (CARD_PROMPT, SMALL_PRINT_PROMPT, NAME_PROMPT):
        # The model makes the rarity up (README, « Limites connues »).
        assert "rarity" not in prompt
