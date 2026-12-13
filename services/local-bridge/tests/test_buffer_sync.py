"""AT-1.8: offline buffering — 1 000 events queued without connectivity, then
synced with no loss and no duplicates; plus idempotency surfacing (AT-1.5
bridge side)."""

from __future__ import annotations

import asyncio
import json
import time

import httpx
from conftest import BASE_URL, TEST_PORT, make_event, ts_headers
from devchronos_bridge.api_client import ApiClient
from devchronos_bridge.server import create_app, sync_buffer
from starlette.testclient import TestClient


def _failing_transport(request: httpx.Request) -> httpx.Response:
    raise httpx.ConnectError("network is down", request=request)


def _post_batches(client: TestClient, token: str, total: int, batch_size: int = 100) -> int:
    """Post `total` valid events in batches with distinct timestamps."""
    queued = 0
    base_ts = int(time.time())
    sent = 0
    batch_no = 0
    while sent < total:
        count = min(batch_size, total - sent)
        events = [make_event(seq=sent + j) for j in range(count)]
        r = client.post(
            "/v1/events",
            json={"events": events},
            headers=ts_headers(token, ts=base_ts + batch_no),
        )
        assert r.status_code == 202, r.text
        body = r.json()
        assert body["rejected"] == []
        assert body["queued"] == count
        queued += body["queued"]
        sent += count
        batch_no += 1
    return queued


def test_offline_buffer_1000_then_sync_with_no_loss(data_dir, paired_config) -> None:
    offline_api = ApiClient(
        "http://api.test", transport=httpx.MockTransport(_failing_transport)
    )
    app = create_app(
        data_dir=data_dir,
        port=TEST_PORT,
        config=paired_config,
        api_client=offline_api,
    )
    client = TestClient(app, base_url=BASE_URL)

    # 1. Offline: every event is accepted by the bridge and queued.
    queued = _post_batches(client, paired_config.localToken, total=1000)
    assert queued == 1000
    buffer = app.state.bridge.buffer
    assert len(buffer) == 1000

    # Buffer contents survive a restart (crash tolerance: reload from disk).
    from devchronos_bridge.buffer import EventBuffer

    reloaded = EventBuffer(data_dir)
    assert len(reloaded) == 1000

    # 2. Connectivity returns: swap in a working transport, run the sync pass.
    seen_ids: list[str] = []

    def working_transport(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/api/v1/events"
        assert request.headers["Authorization"] == f"Bearer {paired_config.clientToken}"
        payload = json.loads(request.content)
        batch = payload["events"]
        assert 1 <= len(batch) <= 100
        for event in batch:
            seen_ids.append(event["eventId"])
        return httpx.Response(
            200, json={"accepted": len(batch), "duplicates": 0, "rejected": []}
        )

    state = app.state.bridge
    state.api_client = ApiClient(
        "http://api.test", transport=httpx.MockTransport(working_transport)
    )
    totals = asyncio.run(sync_buffer(state))

    # 3. No loss, no dupes: exactly 1000 unique eventIds, buffer drained.
    assert totals["forwarded"] == 1000
    assert totals["accepted"] == 1000
    assert len(seen_ids) == 1000
    assert len(set(seen_ids)) == 1000, "event forwarded more than once"
    assert len(buffer) == 0

    # 4. A second sync pass is a no-op (nothing left to forward).
    totals_again = asyncio.run(sync_buffer(state))
    assert totals_again["forwarded"] == 0


def test_permanent_api_failure_is_not_buffered(data_dir, paired_config) -> None:
    def unauthorized(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            401, json={"error": {"code": "unauthorized", "message": "revoked token"}}
        )

    app = create_app(
        data_dir=data_dir,
        port=TEST_PORT,
        config=paired_config,
        api_client=ApiClient("http://api.test", transport=httpx.MockTransport(unauthorized)),
    )
    client = TestClient(app, base_url=BASE_URL)
    r = client.post(
        "/v1/events",
        json={"events": [make_event(seq=1)]},
        headers=ts_headers(paired_config.localToken),
    )
    # Permanent credential failure surfaces instead of silently piling up.
    assert r.status_code == 502
    assert r.json()["error"]["retryable"] is False
    assert len(app.state.bridge.buffer) == 0


def test_idempotent_duplicates_surfaced(data_dir, paired_config) -> None:
    def duplicate_handler(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content)
        count = len(payload["events"])
        # Simulate: 3 new, 7 already in the journal.
        return httpx.Response(
            200, json={"accepted": 3, "duplicates": count - 3, "rejected": []}
        )

    app = create_app(
        data_dir=data_dir,
        port=TEST_PORT,
        config=paired_config,
        api_client=ApiClient(
            "http://api.test", transport=httpx.MockTransport(duplicate_handler)
        ),
    )
    client = TestClient(app, base_url=BASE_URL)
    r = client.post(
        "/v1/events",
        json={"events": [make_event(seq=i) for i in range(10)]},
        headers=ts_headers(paired_config.localToken),
    )
    assert r.status_code == 200
    body = r.json()
    assert body["accepted"] == 3
    assert body["duplicates"] == 7
    assert body["queued"] == 0
    assert len(app.state.bridge.buffer) == 0


def test_unpaired_bridge_queues_events(data_dir, config) -> None:
    app = create_app(data_dir=data_dir, port=TEST_PORT, config=config)
    client = TestClient(app, base_url=BASE_URL)
    r = client.post(
        "/v1/events",
        json={"events": [make_event(seq=i) for i in range(5)]},
        headers=ts_headers(config.localToken),
    )
    assert r.status_code == 202
    body = r.json()
    assert body["queued"] == 5
    assert body["accepted"] == 0
    assert len(app.state.bridge.buffer) == 5
