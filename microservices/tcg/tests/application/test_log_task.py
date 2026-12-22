import logging

import pytest

from tcg_service.application.log_task import LogTaskHandler
from tcg_service.domain.entities.task import Task


def test_logs_the_field_names_but_not_their_values(
    caplog: pytest.LogCaptureFixture,
) -> None:
    with caplog.at_level(logging.INFO):
        LogTaskHandler().handle(Task("1-0", {"type": "secret-value"}))

    record = caplog.records[0]
    assert record.__dict__["entry_id"] == "1-0"
    assert record.__dict__["fields"] == ["type"]
    assert "secret-value" not in str(record.__dict__)
