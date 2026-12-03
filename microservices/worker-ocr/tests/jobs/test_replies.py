import pytest

from app.jobs.replies import as_claimed_entries, as_entries, as_int, as_read_entries

ENTRY = (b"1-0", {b"payload": b"{}"})


def test_an_integer_reply_is_returned_as_is() -> None:
    assert as_int(3) == 3


@pytest.mark.parametrize("reply", [None, "3", b"3", 3.0, True])
def test_anything_else_than_an_integer_is_refused(reply: object) -> None:
    with pytest.raises(TypeError):
        as_int(reply)


def test_entries_are_returned_with_their_fields() -> None:
    assert as_entries([ENTRY, [b"2-0", {}]]) == [ENTRY, (b"2-0", {})]


def test_an_entry_deleted_from_the_stream_has_no_fields() -> None:
    assert as_entries([(b"1-0", None)]) == [(b"1-0", None)]


@pytest.mark.parametrize(
    "reply",
    [
        None,
        "entries",
        [b"1-0"],
        [(b"1-0",)],
        [("1-0", {b"payload": b"{}"})],
        [(b"1-0", {"payload": "{}"})],
        [(b"1-0", [b"payload", b"{}"])],
    ],
)
def test_entries_of_an_unexpected_shape_are_refused(reply: object) -> None:
    with pytest.raises(TypeError):
        as_entries(reply)


@pytest.mark.parametrize("reply", [None, []])
def test_a_read_that_found_nothing_has_no_entries(reply: object) -> None:
    assert as_read_entries(reply) == []


def test_a_read_returns_the_entries_of_its_stream() -> None:
    assert as_read_entries([[b"ocr:jobs", [ENTRY]]]) == [ENTRY]


@pytest.mark.parametrize(
    "reply",
    [
        "entries",
        {b"ocr:jobs": [ENTRY]},
        [[b"ocr:jobs", [ENTRY]], [b"ocr:events", [ENTRY]]],
        [[b"ocr:jobs"]],
    ],
)
def test_a_read_of_an_unexpected_shape_is_refused(reply: object) -> None:
    with pytest.raises(TypeError):
        as_read_entries(reply)


def test_claimed_entries_are_the_second_part_of_the_reply() -> None:
    assert as_claimed_entries([b"0-0", [ENTRY], []]) == [ENTRY]


@pytest.mark.parametrize("reply", [None, [], [b"0-0"], "0-0"])
def test_a_claim_of_an_unexpected_shape_is_refused(reply: object) -> None:
    with pytest.raises(TypeError):
        as_claimed_entries(reply)
