"""Bridge security tests: auth, Origin/Host, body cap, replay window, rate
limit (AT-2.6 groundwork) + pairing endpoint error mapping."""

from __future__ import annotations

import json
import time

import httpx
from conftest import BASE_URL, TEST_PORT, make_event, ts_headers
from devchronos_bridge.api_client import ApiClient
from devchronos_bridge.config import load_config
from devchronos_bridge.server import MAX_BODY_BYTES, create_app
from starlette.testclient import TestClient


def test_health_no_auth(client: TestClient) -> None:
    r = client.get("/v1/health")
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "ok"
    assert body["paired"] is False
    assert body["version"]


def test_missing_local_token_401(client: TestClient) -> None:
    r = client.post(
        "/v1/events",
        json={"events": []},
        headers={"X-Chronos-Timestamp": str(int(time.time()))},
    )
    assert r.status_code == 401
    assert r.json()["error"]["code"] == "unauthorized"


def test_wrong_local_token_401(client: TestClient) -> None:
    r = client.post(
        "/v1/events",
        json={"events": []},
        headers=ts_headers("definitely-wrong-token"),
    )
    assert r.status_code == 401
    assert r.json()["error"]["code"] == "unauthorized"


def test_foreign_origin_403(client: TestClient) -> None:
    r = client.get("/v1/health", headers={"Origin": "https://evil.example"})
    assert r.status_code == 403
    assert r.json()["error"]["code"] == "forbidden"


def test_own_origin_allowed(client: TestClient) -> None:
    r = client.get("/v1/health", headers={"Origin": f"http://127.0.0.1:{TEST_PORT}"})
    assert r.status_code == 200


def test_foreign_host_403(client: TestClient) -> None:
    r = client.get("/v1/health", headers={"Host": "evil.example"})
    assert r.status_code == 403
    assert r.json()["error"]["code"] == "forbidden"


def test_oversized_body_413(client: TestClient) -> None:
    token = client.app.state.bridge.config.localToken
    r = client.post(
        "/v1/events",
        content=b"x" * (MAX_BODY_BYTES + 1),
        headers={"Content-Type": "application/json", **ts_headers(token)},
    )
    assert r.status_code == 413


def test_timestamp_outside_window_409(client: TestClient) -> None:
    token = client.app.state.bridge.config.localToken
    r = client.post(
        "/v1/events",
        json={"events": []},
        headers=ts_headers(token, ts=int(time.time()) + 1000),
    )
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "conflict"


def test_missing_timestamp_400(client: TestClient) -> None:
    token = client.app.state.bridge.config.localToken
    r = client.post("/v1/events", json={"events": []}, headers={"X-Chronos-Local-Token": token})
    assert r.status_code == 400


def test_identical_timestamp_replay_409(client: TestClient) -> None:
    token = client.app.state.bridge.config.localToken
    ts = int(time.time())
    first = client.post("/v1/events", json={"events": []}, headers=ts_headers(token, ts=ts))
    assert first.status_code == 200
    second = client.post("/v1/events", json={"events": []}, headers=ts_headers(token, ts=ts))
    assert second.status_code == 409
    assert "replayed" in second.json()["error"]["message"]


def test_rate_limit_429(client: TestClient) -> None:
    statuses = []
    for _ in range(140):
        statuses.append(client.get("/v1/health").status_code)
    assert statuses[0] == 200
    assert 429 in statuses, "rate limiter never triggered within 140 requests"


def test_events_rejects_oversized_batch(client: TestClient) -> None:
    token = client.app.state.bridge.config.localToken
    events = [make_event(seq=i) for i in range(101)]
    r = client.post("/v1/events", json={"events": events}, headers=ts_headers(token))
    assert r.status_code == 400
    assert "batch" in r.json()["error"]["message"]


def test_events_validates_and_reports_rejections(client: TestClient) -> None:
    token = client.app.state.bridge.config.localToken
    good = make_event(seq=1)
    bad = make_event(seq=2, eventId="nope")
    r = client.post("/v1/events", json={"events": [good, bad]}, headers=ts_headers(token))
    assert r.status_code == 202
    body = r.json()
    assert body["rejected"] and body["rejected"][0]["eventId"] == "nope"
    assert body["queued"] == 1  # the valid event is buffered (unpaired)


# --------------------------------------------------------------------------- #
# Pairing endpoint (mock transport at HTTP level)
# --------------------------------------------------------------------------- #


def test_pair_success_persists_config(data_dir, config) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/api/v1/pairing/exchange"
        assert json.loads(request.content) == {
            "code": "ABC123",
            "kind": "bridge",
            "displayName": "devchronos-bridge",
        }
        return httpx.Response(
            201,
            json={
                "workspaceId": "wsp_1",
                "workspaceRoot": "C:/work/repo",
                "clientId": "client_1",
                "clientToken": "super-secret-client-token",
                "scopes": ["events:write"],
                "expiresAt": "2026-12-14T00:00:00.000Z",
            },
        )

    app = create_app(
        data_dir=data_dir,
        port=TEST_PORT,
        config=config,
        api_client=ApiClient("http://api.test", transport=httpx.MockTransport(handler)),
    )
    client = TestClient(app, base_url=BASE_URL)
    r = client.post(
        "/v1/pair",
        json={"code": "ABC123", "kind": "bridge", "displayName": "devchronos-bridge"},
    )
    assert r.status_code == 200
    body = r.json()
    assert body["workspaceId"] == "wsp_1"
    assert body["clientId"] == "client_1"
    assert body["scopes"] == ["events:write"]
    assert "clientToken" not in body  # token never returned to the caller

    reloaded = load_config(data_dir)
    assert reloaded is not None and reloaded.paired
    assert reloaded.clientToken == "super-secret-client-token"

    health = client.get("/v1/health")
    assert health.json()["paired"] is True


def test_pair_maps_api_error(data_dir, config) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            404,
            json={"error": {"code": "not_found", "message": "unknown pairing code"}},
        )

    app = create_app(
        data_dir=data_dir,
        port=TEST_PORT,
        config=config,
        api_client=ApiClient("http://api.test", transport=httpx.MockTransport(handler)),
    )
    client = TestClient(app, base_url=BASE_URL)
    r = client.post(
        "/v1/pair",
        json={"code": "DEAD00", "kind": "bridge", "displayName": "devchronos-bridge"},
    )
    assert r.status_code == 404
    err = r.json()["error"]
    assert err["code"] == "not_found"
    assert err["retryable"] is False


def test_pair_rate_limit(data_dir, config) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            404,
            json={"error": {"code": "not_found", "message": "unknown pairing code"}},
        )

    app = create_app(
        data_dir=data_dir,
        port=TEST_PORT,
        config=config,
        api_client=ApiClient("http://api.test", transport=httpx.MockTransport(handler)),
    )
    client = TestClient(app, base_url=BASE_URL)
    statuses = []
    for i in range(12):
        r = client.post(
            "/v1/pair",
            json={"code": f"CODE{i:04d}", "kind": "bridge", "displayName": "x"},
        )
        statuses.append(r.status_code)
    # burst capacity is 10; the 11th/12th attempt (within the same second)
    # must be rejected before the bucket refills (1 per 6 s).
    assert statuses[:10] != [429] * 10
    assert 429 in statuses[10:], f"pair limiter did not trigger: {statuses}"
