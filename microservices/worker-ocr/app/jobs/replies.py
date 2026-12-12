"""Narrowing of Redis replies.

redis-py types every command as "sync or async" (`Any | Awaitable[Any]`). The worker
only uses the synchronous client, created without `decode_responses`: these helpers
check at runtime what a reply holds instead of casting.

Replies are kept as bytes on purpose. A stream entry that is not UTF-8 would make a
decoding client fail inside the Redis command, before the worker can drop it, and
every following read would fail on it again.
"""

# One stream entry: its id and its fields. The fields are None when the entry was
# deleted from the stream while still waiting for an acknowledgement.
StreamEntry = tuple[bytes, dict[bytes, bytes] | None]


def as_int(reply: object) -> int:
    if isinstance(reply, int) and not isinstance(reply, bool):
        return reply
    raise TypeError("Unexpected Redis reply: an integer was expected")


def _as_fields(reply: object) -> dict[bytes, bytes] | None:
    if reply is None:
        return None
    if isinstance(reply, dict) and all(
        isinstance(name, bytes) and isinstance(value, bytes)
        for name, value in reply.items()
    ):
        return reply
    raise TypeError("Unexpected Redis reply: stream fields were expected as raw bytes")


def as_entries(reply: object) -> list[StreamEntry]:
    """Entries as XRANGE lists them: `[(id, {field: value}), ...]`."""
    if not isinstance(reply, list):
        raise TypeError("Unexpected Redis reply: a list of entries was expected")
    entries: list[StreamEntry] = []
    for entry in reply:
        if (
            not isinstance(entry, (tuple, list))
            or len(entry) != 2
            or not isinstance(entry[0], bytes)
        ):
            raise TypeError("Unexpected Redis reply: a stream entry was expected")
        entries.append((entry[0], _as_fields(entry[1])))
    return entries


def as_read_entries(reply: object) -> list[StreamEntry]:
    """Entries of an XREAD / XREADGROUP on one stream: `[[stream, entries]]`.

    Nothing to read (the blocking time ran out) comes back as None or an empty list.
    """
    if reply is None or reply == []:
        return []
    if (
        isinstance(reply, list)
        and len(reply) == 1
        and isinstance(reply[0], (tuple, list))
        and len(reply[0]) == 2
    ):
        return as_entries(reply[0][1])
    raise TypeError("Unexpected Redis reply: the entries of one stream were expected")


def as_claimed_entries(reply: object) -> list[StreamEntry]:
    """Entries of an XAUTOCLAIM: `[next id, entries, deleted ids]`."""
    if isinstance(reply, (tuple, list)) and len(reply) >= 2:
        return as_entries(reply[1])
    raise TypeError("Unexpected Redis reply: claimed entries were expected")
