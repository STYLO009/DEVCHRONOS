"""Bridge configuration: data directory, paired-workspace state, local token.

The config file (`<data-dir>/config.json`) holds the API pairing credential
(`clientToken`) and the local shared secret (`localToken`) that local clients
use to authenticate to the bridge. The file is created with owner-only
permissions where the OS supports them.

Windows limitation (documented): `os.makedirs(mode=...)` and `os.chmod` only
affect the read-only attribute on NTFS — there is no POSIX-style owner/group/
other permission model. On Windows the directory/file ACL is inherited from the
parent (`%LOCALAPPDATA%`), which is already user-scoped. Enforcing a strict
owner-only ACL would require `icacls`/pywin32; that is deferred (see
`docs/UNCERTAINTIES.md` territory) — until then treat Windows protection as
"inherited user profile ACL", not `0700`.
"""

from __future__ import annotations

import base64
import json
import os
import secrets
import sys
import tempfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

DEFAULT_PORT = 7749
DEFAULT_API_URL = "http://127.0.0.1:3000"

ENV_PORT = "BRIDGE_PORT"
ENV_API_URL = "BRIDGE_API_URL"
ENV_DATA_DIR = "BRIDGE_DATA_DIR"

CONFIG_FILENAME = "config.json"


def default_data_dir() -> Path:
    """Platform default data dir; overridable via BRIDGE_DATA_DIR."""
    env = os.environ.get(ENV_DATA_DIR)
    if env:
        return Path(env)
    if sys.platform == "win32":
        base = os.environ.get("LOCALAPPDATA")
        if base:
            return Path(base) / "devchronos" / "bridge"
        return Path.home() / "AppData" / "Local" / "devchronos" / "bridge"
    xdg = os.environ.get("XDG_DATA_HOME")
    if xdg:
        return Path(xdg) / "devchronos" / "bridge"
    return Path.home() / ".local" / "share" / "devchronos" / "bridge"


def resolve_data_dir(cli_value: str | Path | None = None) -> Path:
    if cli_value is not None:
        return Path(cli_value)
    return default_data_dir()


def resolve_api_url(cli_value: str | None = None) -> str:
    if cli_value:
        return cli_value.rstrip("/")
    env = os.environ.get(ENV_API_URL)
    if env:
        return env.rstrip("/")
    return DEFAULT_API_URL


def resolve_port(cli_value: int | None = None) -> int:
    if cli_value is not None:
        return int(cli_value)
    env = os.environ.get(ENV_PORT)
    if env:
        return int(env)
    return DEFAULT_PORT


def _generate_local_token() -> str:
    """Random 32-byte base64url secret (no padding), generated once."""
    return base64.urlsafe_b64encode(secrets.token_bytes(32)).decode("ascii").rstrip("=")


@dataclass
class BridgeConfig:
    """Persisted bridge state. Secrets are excluded from `repr`/logs."""

    localToken: str
    workspaceId: str | None = None
    workspaceRoot: str | None = None
    clientId: str | None = None
    clientToken: str | None = None
    scopes: list[str] = field(default_factory=list)

    @property
    def paired(self) -> bool:
        return bool(self.workspaceId and self.clientToken and self.clientId)

    def __repr__(self) -> str:  # never leak secrets into logs
        return (
            "BridgeConfig("
            f"workspaceId={self.workspaceId!r}, "
            f"workspaceRoot={self.workspaceRoot!r}, "
            f"clientId={self.clientId!r}, "
            f"clientToken={'«REDACTED»' if self.clientToken else None}, "
            f"scopes={self.scopes!r}, "
            f"localToken={'«REDACTED»'})"
        )


def config_path(data_dir: Path) -> Path:
    return Path(data_dir) / CONFIG_FILENAME


def ensure_data_dir(data_dir: Path) -> Path:
    data_dir = Path(data_dir)
    data_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    try:
        os.chmod(data_dir, 0o700)  # no-op-ish on Windows; best effort
    except OSError:
        pass
    return data_dir


def save_config(config: BridgeConfig, data_dir: Path) -> Path:
    """Atomically write config.json with owner-only permissions (best effort)."""
    ensure_data_dir(data_dir)
    path = config_path(data_dir)
    payload: dict[str, Any] = {
        "workspaceId": config.workspaceId,
        "workspaceRoot": config.workspaceRoot,
        "clientId": config.clientId,
        "clientToken": config.clientToken,
        "scopes": list(config.scopes),
        "localToken": config.localToken,
    }
    fd, tmp_name = tempfile.mkstemp(dir=str(data_dir), prefix=".config-", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, indent=2)
        try:
            os.chmod(tmp_name, 0o600)
        except OSError:
            pass
        os.replace(tmp_name, path)
    except BaseException:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass
    return path


def load_config(data_dir: Path) -> BridgeConfig | None:
    """Read config.json; None when it does not exist yet (read-only, no writes)."""
    path = config_path(data_dir)
    if not path.is_file():
        return None
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(raw, dict):
        return None
    local_token = raw.get("localToken")
    if not isinstance(local_token, str) or not local_token:
        return None
    scopes = raw.get("scopes")
    return BridgeConfig(
        localToken=local_token,
        workspaceId=raw.get("workspaceId") or None,
        workspaceRoot=raw.get("workspaceRoot") or None,
        clientId=raw.get("clientId") or None,
        clientToken=raw.get("clientToken") or None,
        scopes=list(scopes) if isinstance(scopes, list) else [],
    )


def load_or_create_config(data_dir: Path) -> BridgeConfig:
    """Load config, generating localToken + config.json on first run."""
    existing = load_config(data_dir)
    if existing is not None:
        return existing
    config = BridgeConfig(localToken=_generate_local_token())
    save_config(config, data_dir)
    return config
