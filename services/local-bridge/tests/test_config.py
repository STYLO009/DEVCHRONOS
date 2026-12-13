"""Config persistence security: owner-only file, secret-free repr/logging."""

from __future__ import annotations

import base64
import json
import os
import re
from pathlib import Path

import structlog
from devchronos_bridge.config import (
    config_path,
    load_config,
    load_or_create_config,
    save_config,
)


def test_first_run_creates_config_with_strong_local_token(tmp_path: Path) -> None:
    data = tmp_path / "bridge-data"
    cfg = load_or_create_config(data)

    path = config_path(data)
    assert path.is_file()
    assert cfg.localToken
    # 32 random bytes, base64url without padding.
    assert re.fullmatch(r"[A-Za-z0-9_-]{43}", cfg.localToken), cfg.localToken
    padded = cfg.localToken + "=" * (-len(cfg.localToken) % 4)
    assert len(base64.urlsafe_b64decode(padded)) == 32
    assert cfg.paired is False

    # Second load returns the same persisted token (not regenerated).
    again = load_or_create_config(data)
    assert again.localToken == cfg.localToken


def test_config_file_owner_only(tmp_path: Path) -> None:
    data = tmp_path / "bridge-data"
    cfg = load_or_create_config(data)
    cfg.workspaceId = "wsp_x"
    cfg.clientId = "client_x"
    cfg.clientToken = "client-secret-value"
    save_config(cfg, data)

    path = config_path(data)
    if os.name == "nt":
        # NTFS has no POSIX mode bits; the file lives under the user profile
        # ACL (documented limitation in config.py). Assert it exists + parses.
        assert path.is_file()
        raw = json.loads(path.read_text(encoding="utf-8"))
        assert raw["localToken"] == cfg.localToken
    else:
        assert path.stat().st_mode & 0o077 == 0, "config.json is group/world accessible"
        assert data.stat().st_mode & 0o077 == 0, "data dir is group/world accessible"


def test_repr_never_contains_secrets(tmp_path: Path) -> None:
    data = tmp_path / "bridge-data"
    cfg = load_or_create_config(data)
    cfg.workspaceId = "wsp_x"
    cfg.clientId = "client_x"
    cfg.clientToken = "super-secret-client-token"
    save_config(cfg, data)

    assert cfg.localToken not in repr(cfg)
    assert "super-secret-client-token" not in repr(cfg)
    assert "«REDACTED»" in repr(cfg)

    # The same must hold when the repr flows through structlog.
    with structlog.testing.capture_logs() as records:
        logger = structlog.get_logger("config-test")
        logger.info("config_state", config=repr(cfg), clientId=cfg.clientId)
    assert records, "no log records captured"
    for record in records:
        text = json.dumps(record, default=str)
        assert cfg.localToken not in text
        assert "super-secret-client-token" not in text


def test_load_config_tolerates_corrupt_file(tmp_path: Path) -> None:
    data = tmp_path / "bridge-data"
    data.mkdir(parents=True)
    (data / "config.json").write_text("{not json", encoding="utf-8")
    assert load_config(data) is None

    # Missing localToken is not a usable config either.
    (data / "config.json").write_text('{"workspaceId": "wsp_1"}', encoding="utf-8")
    assert load_config(data) is None
