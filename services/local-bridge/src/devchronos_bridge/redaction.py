"""Secret redaction — Python mirror of `apps/web/src/lib/redaction.ts`.

Two rule families (docs/EVENT-PROTOCOL.md §4):
  1. deny-by-pattern: known secret shapes inside any string value;
  2. deny-by-key-name: any payload key that *names* a secret has its value
     replaced regardless of content.

The rule set and walk semantics (max depth 8, never throws) must stay in sync
with the TypeScript side — parity is enforced by tests on both sides.
"""

from __future__ import annotations

import re
from typing import Any

import structlog

log = structlog.get_logger(__name__)

REDACTED = "«REDACTED»"
MAX_DEPTH = 8

# Order matters: rules run sequentially over the (possibly already rewritten)
# string, exactly like PATTERN_RULES in the TypeScript implementation.
_PATTERN_RULES: list[tuple[str, re.Pattern[str]]] = [
    (
        "private_key",
        re.compile(
            r"-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?"
            r"-----END [A-Z ]*PRIVATE KEY-----"
        ),
    ),
    ("jwt", re.compile(r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\b")),
    ("openai_key", re.compile(r"\bsk-[A-Za-z0-9_-]{16,}\b")),
    ("github_token", re.compile(r"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b")),
    ("github_pat", re.compile(r"\bgithub_pat_[A-Za-z0-9_]{20,}\b")),
    ("aws_access_key", re.compile(r"\bAKIA[0-9A-Z]{16}\b")),
    ("bearer_token", re.compile(r"\bBearer\s+[A-Za-z0-9._~+/=-]{16,}")),
    ("url_credentials", re.compile(r"\b[a-z][a-z0-9+.-]*://[^/\s:@]+:[^/\s@]+@", re.IGNORECASE)),
    (
        "env_assignment",
        re.compile(
            r"\b([A-Za-z0-9_]*(?:PASSWORD|PASSWD|SECRET|TOKEN|API_?KEY|PRIVATE_KEY|"
            r"CREDENTIALS)[A-Za-z0-9_]*)\s*[=:]\s*"
            r"(\"[^\"]{3,}\"|'[^']{3,}'|[^\s\"';,]{3,})"
        ),
    ),
]

_SECRET_KEY_RE = re.compile(
    r"(password|passwd|secret|token|api_?key|authorization|cookie|credential|private_key)",
    re.IGNORECASE,
)

_URL_CRED_RE = re.compile(r"://[^/\s:@]+:[^/\s@]+@")


def _redact_string(text: str) -> tuple[str, set[str]]:
    hits: set[str] = set()
    for name, pattern in _PATTERN_RULES:
        if not pattern.search(text):
            continue
        hits.add(name)
        if name == "env_assignment":
            # Keep the variable name visible, drop only the value.
            def env_repl(match: re.Match[str]) -> str:
                m = match.group(0)
                eq = re.search(r"[=:]", m)
                if eq is None:
                    return REDACTED
                return m[: eq.end()] + REDACTED

            text = pattern.sub(env_repl, text)
        elif name == "url_credentials":
            # scheme://user:pass@ → scheme://«REDACTED»@
            text = _URL_CRED_RE.sub("://«REDACTED»@", text)
        else:
            text = pattern.sub(REDACTED, text)
    return text, hits


def _walk(value: Any, depth: int, hits: set[str]) -> Any:
    if depth > MAX_DEPTH:
        return value
    if isinstance(value, str):
        text, local_hits = _redact_string(value)
        hits |= local_hits
        return text
    if isinstance(value, list):
        return [_walk(item, depth + 1, hits) for item in value]
    if isinstance(value, dict):
        out: dict[Any, Any] = {}
        for key, item in value.items():
            if (
                isinstance(key, str)
                and _SECRET_KEY_RE.search(key)
                and item is not None
                and item != ""
            ):
                hits.add(f"key_name:{key}")
                out[key] = REDACTED
            else:
                out[key] = _walk(item, depth + 1, hits)
        return out
    return value


def redact_payload(payload: Any) -> tuple[Any, bool, set[str]]:
    """Recursively redact a payload. Never throws; pure function.

    Returns `(value, redacted, hits)`.
    """
    try:
        hits: set[str] = set()
        value = _walk(payload, 0, hits)
        return value, len(hits) > 0, hits
    except Exception as exc:  # noqa: BLE001 - contract: redaction never raises
        log.warning("redaction_failed", error=type(exc).__name__)
        return payload, False, set()
