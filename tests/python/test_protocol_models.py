"""Python side of the event contract (AT: generated models match the zod source)."""

import uuid

import pytest
from pydantic import ValidationError

from devchronos_protocol import EventEnvelope, EventMeta


def make_event(**overrides):
    event = {
        "eventId": str(uuid.uuid4()),
        "workspaceId": "wsp_test",
        "sessionId": "ses_1",
        "ts": "2026-12-13T10:22:31.412Z",
        "source": "bridge",
        "type": "command.failed",
        "correlationId": "cor_1",
        "schemaVersion": 1,
        "payload": {"argv": ["node", "server.js"], "exitCode": 1, "durationMs": 10},
        "meta": {"redacted": True, "seq": 7, "truncated": False},
    }
    event.update(overrides)
    return event


def test_valid_event_parses():
    model = EventEnvelope.model_validate(make_event())
    assert model.type == "command.failed"
    assert model.schemaVersion == 1
    assert model.meta is not None and model.meta.redacted is True


def test_rejects_non_uuid_event_id():
    with pytest.raises(ValidationError):
        EventEnvelope.model_validate(make_event(eventId="not-a-uuid"))


def test_rejects_wrong_schema_version():
    with pytest.raises(ValidationError):
        EventEnvelope.model_validate(make_event(schemaVersion=2))


def test_rejects_unknown_event_type():
    with pytest.raises(ValidationError):
        EventEnvelope.model_validate(make_event(type="evil.exec"))


def test_rejects_missing_required_field():
    bad = make_event()
    del bad["correlationId"]
    with pytest.raises(ValidationError):
        EventEnvelope.model_validate(bad)


def test_event_meta_alias():
    meta = EventMeta.model_validate({"redacted": True})
    assert meta.truncated is False
