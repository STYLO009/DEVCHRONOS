"""Redaction parity with apps/web/src/lib/redaction.ts (AT-1.6, unit side).

Same crafted inputs as the TypeScript tests: the rule set and key-name rule
must produce identical outcomes on both sides of the bridge/API boundary.
"""

from __future__ import annotations

from devchronos_bridge.redaction import REDACTED, redact_payload

JWT = (
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9."
    "eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6Ikpvb24gRG9lIn0."
    "SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJVadQssw5c"
)
OPENAI_KEY = "sk-proj-abcDEF1234567890ghijklmn"
GITHUB_TOKEN = "ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4P5q6R7s8"
AWS_KEY = "AKIA" + "123456789ABCDEFG"  # exactly 16 chars after AKIA
BEARER = "Bearer " + "tok3nV4lueABCDEF123456"
CONN_STRING = "postgresql://dbuser:dbpass@dbhost:5432/mydb"
ENV_ASSIGNMENT = "API_KEY=abcdef123456"
PEM_KEY = (
    "-----BEGIN RSA PRIVATE KEY-----\n"
    "MIIEowIBAAKCAQEA0Z3VS5JJcds3xfn/ygWyF6PZF1pG+nO7Za5xL4\n"
    "-----END RSA PRIVATE KEY-----"
)

ALL_SECRETS = [JWT, OPENAI_KEY, GITHUB_TOKEN, AWS_KEY, BEARER, CONN_STRING, ENV_ASSIGNMENT, PEM_KEY]


def test_pattern_rules_redact_every_crafted_secret() -> None:
    payload = {"output": "line1\n" + "\n".join(ALL_SECRETS) + "\nline2", "note": "safe text"}
    value, redacted, hits = redact_payload(payload)

    assert redacted is True
    text = value["output"]
    for secret in ALL_SECRETS:
        assert secret not in text, f"secret leaked: {secret[:24]}..."
    assert REDACTED in text
    assert value["note"] == "safe text"  # non-secret sibling untouched
    assert {
        "jwt",
        "openai_key",
        "github_token",
        "aws_access_key",
        "bearer_token",
        "url_credentials",
        "env_assignment",
        "private_key",
    } <= hits


def test_env_assignment_keeps_variable_name() -> None:
    value, redacted, hits = redact_payload({"log": f"config loaded: {ENV_ASSIGNMENT}"})
    assert redacted is True
    assert "env_assignment" in hits
    assert "API_KEY=" + REDACTED in value["log"]
    assert "abcdef123456" not in value["log"]


def test_url_credentials_keep_scheme_host_path() -> None:
    value, redacted, _hits = redact_payload({"dsn": CONN_STRING})
    assert redacted is True
    assert value["dsn"] == f"postgresql://{REDACTED}@dbhost:5432/mydb"
    assert "dbpass" not in value["dsn"]


def test_deny_by_key_name_rule() -> None:
    value, redacted, hits = redact_payload(
        {"password": "hunter2", "nested": {"api_key": "whatever", "ok": 1}}
    )
    assert redacted is True
    assert value["password"] == REDACTED
    assert value["nested"]["api_key"] == REDACTED
    assert value["nested"]["ok"] == 1
    assert "key_name:password" in hits
    assert "key_name:api_key" in hits


def test_key_name_rule_skips_empty_values() -> None:
    # Mirrors TS: null / undefined / "" keep their value (nothing to hide).
    value, redacted, hits = redact_payload({"token": "", "secret": None})
    assert value == {"token": "", "secret": None}
    assert redacted is False
    assert hits == set()


def test_clean_payload_passes_through_unchanged() -> None:
    payload = {
        "argv": ["pnpm", "typecheck"],
        "exitCode": 0,
        "note": "build succeeded on port 3000",
        "lines": [1, 2, 3],
        "nested": {"relPath": "src/app.ts"},
    }
    value, redacted, hits = redact_payload(payload)
    assert value == payload
    assert redacted is False
    assert hits == set()


def test_depth_cap_does_not_throw() -> None:
    deep: dict = {"leaf": JWT}
    node = deep
    for _ in range(20):
        node["child"] = {}
        node = node["child"]
    node["leaf"] = JWT
    value, _redacted, _hits = redact_payload(deep)
    assert isinstance(value, dict)  # never throws, returns a structure


def test_never_throws_on_odd_input() -> None:
    for weird in (None, 42, 3.14, True, b"bytes", object()):
        _value, redacted, hits = redact_payload(weird)
        assert redacted is False
        assert hits == set()
