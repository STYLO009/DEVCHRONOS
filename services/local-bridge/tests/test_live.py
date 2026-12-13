"""`/v1/live` WebSocket: token auth (close 4044) + fan-out of accepted events."""

from __future__ import annotations

import pytest
from conftest import BASE_URL, TEST_PORT, make_event, ts_headers
from devchronos_bridge.server import create_app
from starlette.testclient import TestClient
from starlette.websockets import WebSocketDisconnect


def test_live_bad_token_closes_4044(data_dir, config) -> None:
    app = create_app(data_dir=data_dir, port=TEST_PORT, config=config)
    with TestClient(app, base_url=BASE_URL) as client:
        with (
            pytest.raises(WebSocketDisconnect) as excinfo,
            client.websocket_connect(
                "/v1/live?token=wrong-token", headers={"host": f"127.0.0.1:{TEST_PORT}"}
            ),
        ):
            pass
        assert excinfo.value.code == 4044


def test_live_missing_token_closes_4044(data_dir, config) -> None:
    app = create_app(data_dir=data_dir, port=TEST_PORT, config=config)
    with TestClient(app, base_url=BASE_URL) as client:
        with pytest.raises(WebSocketDisconnect) as excinfo, client.websocket_connect(
            "/v1/live", headers={"host": f"127.0.0.1:{TEST_PORT}"}
        ):
            pass
        assert excinfo.value.code == 4044


def test_live_broadcasts_accepted_events(data_dir, config) -> None:
    app = create_app(data_dir=data_dir, port=TEST_PORT, config=config)
    with (
        TestClient(app, base_url=BASE_URL) as client,
        client.websocket_connect(
            f"/v1/live?token={config.localToken}",
            headers={"host": f"127.0.0.1:{TEST_PORT}"},
        ) as ws,
    ):
        event = make_event(seq=7)
        r = client.post(
            "/v1/events",
            json={"events": [event]},
            headers=ts_headers(config.localToken),
        )
        assert r.status_code == 202  # unpaired → queued, still broadcast
        message = ws.receive_json()
        assert message["kind"] == "events"
        assert message["events"][0]["eventId"] == event["eventId"]
