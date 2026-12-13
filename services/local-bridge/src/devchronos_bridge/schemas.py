"""Event validation: generated pydantic envelope + JSON Schema payload.

Envelope validation uses the generated `EventEnvelope` model (single source of
truth: `packages/protocol/schemas/envelope.schema.json`); the type-specific
payload is validated with jsonschema Draft 2020-12 against
`packages/protocol/schemas/payloads/<type>.schema.json`.

In addition to the schemas, a structural path-traversal guard rejects `relPath`
values containing `..` segments or absolute paths (THREAT-MODEL.md B2: path
traversal must be rejected at the boundary, independent of schema drift).
"""

from __future__ import annotations

import json
import re
from functools import lru_cache
from pathlib import Path
from typing import Any

import jsonschema
from devchronos_protocol import EventEnvelope
from pydantic import ValidationError as PydanticValidationError

_REPO_MARKER = "pnpm-workspace.yaml"
_SCHEMA_DIR = Path("packages") / "protocol" / "schemas"
_TRAVERSAL_KEY = "relPath"
_DRIVE_RE = re.compile(r"^[A-Za-z]:")


def find_repo_root(start: Path | None = None) -> Path:
    """Walk up from `start` (default: this file) until pnpm-workspace.yaml."""
    candidates: list[Path] = []
    if start is not None:
        candidates.append(Path(start))
    candidates.append(Path(__file__).resolve())
    candidates.append(Path.cwd())
    for base in candidates:
        base = base if base.is_dir() else base.parent
        for directory in [base, *base.parents]:
            if (directory / _REPO_MARKER).is_file():
                return directory
    raise FileNotFoundError(
        f"repo root not found: no {_REPO_MARKER} above {start or Path.cwd()}"
    )


@lru_cache(maxsize=1)
def schema_root() -> Path:
    return find_repo_root() / _SCHEMA_DIR


@lru_cache(maxsize=64)
def payload_schema(event_type: str) -> dict[str, Any]:
    """Load `payloads/<type>.schema.json` (cached). Raises KeyError if unknown."""
    path = schema_root() / "payloads" / f"{event_type}.schema.json"
    if not path.is_file():
        raise KeyError(event_type)
    with path.open(encoding="utf-8") as fh:
        return json.load(fh)


def _problem(event: Any, message: str, details: list[dict[str, str]] | None = None) -> dict:
    event_id = ""
    if isinstance(event, dict):
        raw_id = event.get("eventId")
        event_id = str(raw_id) if raw_id is not None else ""
    problem: dict[str, Any] = {
        "eventId": event_id,
        "code": "validation_failed",
        "message": message,
    }
    if details:
        problem["details"] = details
    return problem


def _check_rel_traversal(payload: Any) -> str | None:
    """Reject workspace-relative paths with `..` segments or absolute paths."""
    if not isinstance(payload, dict):
        return None
    rel_path = payload.get(_TRAVERSAL_KEY)
    if not isinstance(rel_path, str):
        return None
    if "\x00" in rel_path:
        return f"{_TRAVERSAL_KEY} contains NUL byte"
    if rel_path.startswith(("/", "\\")):
        return f"{_TRAVERSAL_KEY} must be relative, not absolute"
    if _DRIVE_RE.match(rel_path):
        return f"{_TRAVERSAL_KEY} must not contain a drive specifier"
    segments = re.split(r"[\\/]", rel_path)
    if ".." in segments:
        return f"{_TRAVERSAL_KEY} must not contain '..' traversal segments"
    return None


def validate_event(event: Any) -> dict | None:
    """Validate one event envelope + payload.

    Returns `None` when valid, otherwise a structured problem with
    `eventId`, `code: "validation_failed"`, `message` (and `details`).
    Never raises for invalid input.
    """
    if not isinstance(event, dict):
        return _problem(event, "event must be a JSON object")
    try:
        EventEnvelope.model_validate(event)
    except PydanticValidationError as exc:
        details = [
            {"path": ".".join(str(p) for p in err["loc"]), "issue": err["msg"]}
            for err in exc.errors()[:5]
        ]
        first = details[0] if details else {"path": "", "issue": "invalid envelope"}
        return _problem(event, f"envelope: {first['issue']}", details)

    event_type = str(event.get("type", ""))
    try:
        schema = payload_schema(event_type)
    except (KeyError, OSError, ValueError):
        return _problem(event, f"no payload schema for event type {event_type!r}")

    validator = jsonschema.Draft202012Validator(schema)
    errors = sorted(validator.iter_errors(event.get("payload")), key=lambda e: e.path)
    if errors:
        err = errors[0]
        path = ".".join(str(p) for p in ("payload", *err.path))
        return _problem(
            event,
            f"payload invalid for {event_type}: {err.message}",
            [{"path": path, "issue": err.message}],
        )

    traversal = _check_rel_traversal(event.get("payload"))
    if traversal:
        return _problem(
            event,
            traversal,
            [{"path": f"payload.{_TRAVERSAL_KEY}", "issue": traversal}],
        )
    return None
