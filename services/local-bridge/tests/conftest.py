"""Shared fixtures/helpers for local-bridge tests."""

from __future__ import annotations

import time
import uuid
from pathlib import Path

import pytest
from devchronos_bridge.config import (
    BridgeConfig,
    load_or_create_config,
    save_config,
)
from devchronos_bridge.server import create_app
from starlette.testclient import TestClient

TEST_PORT = 7749
BASE_URL = f"http://127.0.0.1:{TEST_PORT}"


@pytest.fixture
def data_dir(tmp_path: Path) -> Path:
    d = tmp_path / "bridge-data"
    d.mkdir(parents=True, exist_ok=True)
    return d


@pytest.fixture
def config(data_dir: Path) -> BridgeConfig:
    return load_or_create_config(data_dir)


@pytest.fixture
def paired_config(data_dir: Path) -> BridgeConfig:
    cfg = load_or_create_config(data_dir)
    cfg.workspaceId = "wsp_test"
    cfg.workspaceRoot = str(data_dir)
    cfg.clientId = "client_test"
    cfg.clientToken = "test-client-token-do-not-log"
    cfg.scopes = ["events:write"]
    save_config(cfg, data_dir)
    return cfg


@pytest.fixture
def app(data_dir: Path, config: BridgeConfig):
    return create_app(data_dir=data_dir, port=TEST_PORT, config=config)


@pytest.fixture
def client(app):
    return TestClient(app, base_url=BASE_URL)


def ts_headers(token: str, ts: int | None = None) -> dict[str, str]:
    return {
        "X-Chronos-Local-Token": token,
        "X-Chronos-Timestamp": str(int(time.time()) if ts is None else ts),
    }


def make_event(
    seq: int = 0,
    *,
    event_type: str = "command.failed",
    payload: dict | None = None,
    **overrides,
) -> dict:
    """A valid envelope for the given type (defaults: command.failed)."""
    if payload is None:
        payload = {
            "argv": ["node", "server.js"],
            "exitCode": 1,
            "durationMs": 12,
            "stderrExcerpt": "Error: listen EADDRINUSE: address already in use 127.0.0.1:3000",
        }
    event: dict = {
        "eventId": str(uuid.uuid4()),
        "workspaceId": "wsp_test",
        "sessionId": None,
        "ts": "2026-12-13T10:22:31.412Z",
        "source": "cli",
        "type": event_type,
        "correlationId": f"cor_{seq}",
        "schemaVersion": 1,
        "payload": payload,
        "meta": {"redacted": False, "seq": seq},
    }
    event.update(overrides)
    return event
