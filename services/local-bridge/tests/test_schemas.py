"""Schema validation tests (envelope + payload + traversal guard).

Covered: valid command.failed passes; unknown type / wrong schemaVersion /
non-UUID eventId fail; `relPath` traversal rejected.
"""

from __future__ import annotations

from conftest import make_event
from devchronos_bridge.schemas import validate_event


def test_valid_command_failed_passes() -> None:
    assert validate_event(make_event(seq=1)) is None


def test_valid_file_modified_passes() -> None:
    event = make_event(
        event_type="file.modified",
        payload={"relPath": "src/app.ts", "changeKind": "modified", "linesAdded": 3},
    )
    assert validate_event(event) is None


def test_unknown_event_type_fails() -> None:
    event = make_event(event_type="nope.nope")
    problem = validate_event(event)
    assert problem is not None
    assert problem["code"] == "validation_failed"
    assert problem["eventId"] == event["eventId"]


def test_wrong_schema_version_fails() -> None:
    problem = validate_event(make_event(schemaVersion=2))
    assert problem is not None
    assert problem["code"] == "validation_failed"


def test_non_uuid_event_id_fails() -> None:
    problem = validate_event(make_event(eventId="not-a-uuid"))
    assert problem is not None
    assert problem["code"] == "validation_failed"


def test_relpath_traversal_rejected() -> None:
    event = make_event(
        event_type="file.modified",
        payload={"relPath": "../../etc/passwd", "changeKind": "modified"},
    )
    problem = validate_event(event)
    assert problem is not None
    assert problem["code"] == "validation_failed"
    assert "traversal" in problem["message"] or ".." in problem["message"]


def test_relpath_absolute_rejected() -> None:
    event = make_event(
        event_type="file.modified",
        payload={"relPath": "C:\\Windows\\system32\\evil.dll", "changeKind": "added"},
    )
    problem = validate_event(event)
    assert problem is not None
    assert problem["code"] == "validation_failed"


def test_payload_schema_violation_fails() -> None:
    # argv is required by command.failed.payload
    event = make_event(payload={"exitCode": 1})
    problem = validate_event(event)
    assert problem is not None
    assert problem["code"] == "validation_failed"
    assert problem["details"][0]["path"].startswith("payload")


def test_non_object_event_fails_cleanly() -> None:
    problem = validate_event(["not", "an", "event"])
    assert problem is not None
    assert problem["code"] == "validation_failed"
