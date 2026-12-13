"""Loopback-only bridge HTTP+WS server (Starlette ASGI).

Security posture (docs/THREAT-MODEL.md B1):
- binds 127.0.0.1 only (enforced by the caller — uvicorn `host="127.0.0.1"`;
  `__main__.serve` hardcodes loopback);
- `Host` allowlist (DNS-rebinding defense) and `Origin` allowlist;
- per-IP token-bucket rate limiting (120 req/min global, 10 burst / 1 per 6 s
  for pairing);
- body-size cap (1 MB);
- local clients authenticate with `X-Chronos-Local-Token`; requests carry
  `X-Chronos-Timestamp` inside a ±300 s replay window with a per-timestamp
  nonce cache;
- events are schema-validated, redacted, then forwarded to the API or queued
  in the offline buffer.

Tokens are never logged.
"""

from __future__ import annotations

import asyncio
import hmac
import json
import re
import threading
import time
import uuid
from collections.abc import Callable
from contextlib import asynccontextmanager, suppress
from pathlib import Path
from typing import Any

import anyio
import structlog
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Route, WebSocketRoute
from starlette.websockets import WebSocket, WebSocketDisconnect

from . import __version__
from .api_client import ApiClient, BridgeApiError
from .buffer import EventBuffer
from .config import (
    BridgeConfig,
    load_or_create_config,
    resolve_api_url,
    resolve_data_dir,
    resolve_port,
    save_config,
)
from .redaction import redact_payload
from .schemas import validate_event

log = structlog.get_logger(__name__)

MAX_BODY_BYTES = 1_000_000  # 1 MB per request
REPLAY_WINDOW_S = 300  # ±5 min (docs/EVENT-PROTOCOL.md §2)
NONCE_TTL_S = 600  # keep seen timestamps longer than the window
MAX_BATCH = 100  # events per POST (docs/EVENT-PROTOCOL.md §2)

GLOBAL_RATE_CAPACITY = 120
GLOBAL_RATE_PER_SECOND = 2.0  # 120/min
PAIR_RATE_CAPACITY = 10
PAIR_RATE_PER_SECOND = 1.0 / 6.0  # 1 per 6 s

# ASGITransport (Starlette TestClient) reports "testclient" as peer host; it is
# an in-process sentinel, not a network peer. Everything else must be loopback.
ALLOWED_PEERS = frozenset({"127.0.0.1", "::1", "localhost", "testclient"})
ALLOWED_HOSTNAMES = frozenset({"127.0.0.1", "localhost", "::1"})

WS_CLOSE_BAD_TOKEN = 4044
WS_CLOSE_BAD_ORIGIN = 4003


def api_error(
    status: int,
    code: str,
    message: str,
    *,
    retryable: bool = False,
    details: list[dict[str, str]] | None = None,
) -> JSONResponse:
    err: dict[str, Any] = {
        "code": code,
        "message": message,
        "requestId": f"req_{uuid.uuid4().hex[:16]}",
        "retryable": retryable,
    }
    if details:
        err["details"] = details
    return JSONResponse({"error": err}, status_code=status)


class TokenBucket:
    """In-memory token bucket; `capacity` burst with constant refill rate.

    Uses a plain threading lock: the critical section never awaits, and this
    keeps the bucket usable across event loops (TestClient portals etc.).
    """

    def __init__(
        self,
        capacity: float,
        refill_per_second: float,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.capacity = float(capacity)
        self.refill_per_second = float(refill_per_second)
        self._clock = clock
        self._tokens = float(capacity)
        self._updated = clock()
        self._lock = threading.Lock()

    def take(self, n: float = 1.0) -> bool:
        with self._lock:
            now = self._clock()
            self._tokens = min(
                self.capacity, self._tokens + (now - self._updated) * self.refill_per_second
            )
            self._updated = now
            if self._tokens >= n:
                self._tokens -= n
                return True
            return False


def _parse_host(host_header: str) -> tuple[str, int | None]:
    """Split a Host header into (hostname, port|None); IPv6 literals supported."""
    host_header = host_header.strip()
    if host_header.startswith("["):
        match = re.match(r"^\[([^\]]+)\](?::(\d+))?$", host_header)
        if match:
            return match.group(1), int(match.group(2)) if match.group(2) else None
        return host_header, None
    if host_header.count(":") == 1:
        name, _, port = host_header.partition(":")
        if port.isdigit():
            return name.lower(), int(port)
    return host_header.lower(), None


class SecurityMiddleware:
    """Host/Origin/peer/rate/body-size checks for every HTTP request.

    WebSocket handshakes get the peer + Host checks (rejected with a pre-accept
    close, which ASGI servers surface as an HTTP 403 handshake failure); token
    and Origin checks for `/v1/live` happen in the endpoint.
    """

    def __init__(self, app: Any, state: BridgeState) -> None:
        self.app = app
        self.state = state

    async def __call__(self, scope: dict, receive: Any, send: Any) -> None:
        scope_type = scope.get("type")
        if scope_type not in ("http", "websocket"):
            await self.app(scope, receive, send)
            return

        headers = {
            k.decode("latin-1").lower(): v.decode("latin-1")
            for k, v in scope.get("headers", [])
        }

        client = scope.get("client")
        peer = client[0] if client else None
        if peer not in ALLOWED_PEERS:
            await self._reject(scope, receive, send, 403, "forbidden", "non-loopback peer")
            return

        hostname, host_port = _parse_host(headers.get("host", ""))
        if hostname not in ALLOWED_HOSTNAMES or (
            host_port is not None and host_port != self.state.port
        ):
            await self._reject(scope, receive, send, 403, "forbidden", "invalid Host header")
            return

        origin = headers.get("origin")
        if origin is not None and origin not in self.state.allowed_origins:
            await self._reject(scope, receive, send, 403, "forbidden", "invalid Origin header")
            return

        if scope_type == "websocket":
            await self.app(scope, receive, send)
            return

        if not self.state.rate_limiter.take():
            await self._reject(
                scope, receive, send, 429, "rate_limited", "too many requests", retryable=True
            )
            return

        content_length = headers.get("content-length")
        if content_length is not None:
            try:
                declared = int(content_length)
            except ValueError:
                await self._reject(
                    scope, receive, send, 400, "validation_failed", "invalid Content-Length"
                )
                return
            if declared > MAX_BODY_BYTES:
                await self._reject(
                    scope,
                    receive,
                    send,
                    413,
                    "validation_failed",
                    f"body exceeds {MAX_BODY_BYTES} bytes",
                )
                return

        await self.app(scope, receive, send)

    async def _reject(
        self,
        scope: dict,
        receive: Any,
        send: Any,
        status: int,
        code: str,
        message: str,
        *,
        retryable: bool = False,
    ) -> None:
        if scope.get("type") == "websocket":
            await send({"type": "websocket.close", "code": 4003})
            return

        async def _noop() -> dict:
            return {"type": "http.disconnect"}

        response = api_error(status, code, message, retryable=retryable)
        await response(scope, _noop, send)


class BridgeState:
    def __init__(
        self,
        *,
        data_dir: Path,
        port: int,
        api_url: str,
        config: BridgeConfig,
        api_client: ApiClient,
    ) -> None:
        self.data_dir = data_dir
        self.port = port
        self.api_url = api_url
        self.config = config
        self.api_client = api_client
        self.buffer = EventBuffer(data_dir)
        self.rate_limiter = TokenBucket(GLOBAL_RATE_CAPACITY, GLOBAL_RATE_PER_SECOND)
        self.pair_limiter = TokenBucket(PAIR_RATE_CAPACITY, PAIR_RATE_PER_SECOND)
        self.nonces: dict[str, float] = {}  # X-Chronos-Timestamp → expiry (epoch s)
        self.live_clients: set[WebSocket] = set()
        self.allowed_origins = frozenset(
            {f"http://127.0.0.1:{port}", f"http://localhost:{port}"}
        )
        self.sync_task: asyncio.Task | None = None

    def prune_nonces(self, now: float | None = None) -> None:
        now = time.time() if now is None else now
        expired = [ts for ts, expiry in self.nonces.items() if expiry < now]
        for ts in expired:
            del self.nonces[ts]
        while len(self.nonces) > 4096:
            self.nonces.pop(next(iter(self.nonces)))


def create_app(
    *,
    data_dir: str | Path | None = None,
    port: int | None = None,
    api_url: str | None = None,
    api_client: ApiClient | None = None,
    config: BridgeConfig | None = None,
) -> Starlette:
    """Build the bridge ASGI app bound (by the caller) to 127.0.0.1."""
    resolved_data_dir = resolve_data_dir(data_dir)
    resolved_port = resolve_port(port)
    resolved_api_url = resolve_api_url(api_url)
    resolved_config = config if config is not None else load_or_create_config(resolved_data_dir)
    resolved_client = api_client if api_client is not None else ApiClient(resolved_api_url)

    state = BridgeState(
        data_dir=resolved_data_dir,
        port=resolved_port,
        api_url=resolved_api_url,
        config=resolved_config,
        api_client=resolved_client,
    )

    @asynccontextmanager
    async def lifespan(app: Starlette):
        state.sync_task = asyncio.create_task(_sync_loop(state))
        try:
            yield
        finally:
            state.sync_task.cancel()
            with suppress(asyncio.CancelledError):
                await state.sync_task

    app = Starlette(
        routes=[
            Route("/v1/health", health, methods=["GET"]),
            Route("/v1/pair", pair, methods=["POST"]),
            Route("/v1/events", events, methods=["POST"]),
            WebSocketRoute("/v1/live", live),
        ],
        lifespan=lifespan,
    )
    app.state.bridge = state
    app.add_middleware(SecurityMiddleware, state=state)
    return app


# --------------------------------------------------------------------------- #
# Endpoints
# --------------------------------------------------------------------------- #


async def health(request: Request) -> JSONResponse:
    state: BridgeState = request.app.state.bridge
    body: dict[str, Any] = {"status": "ok", "paired": state.config.paired, "version": __version__}
    if state.config.paired:
        body["workspaceId"] = state.config.workspaceId
    return JSONResponse(body)


def _require_json(request: Request) -> JSONResponse | None:
    content_type = request.headers.get("content-type", "")
    if not content_type.lower().startswith("application/json"):
        return api_error(415, "validation_failed", "Content-Type must be application/json")
    return None


async def _read_json(request: Request) -> tuple[Any | None, JSONResponse | None]:
    raw = await request.body()
    if len(raw) > MAX_BODY_BYTES:
        return None, api_error(
            413, "validation_failed", f"body exceeds {MAX_BODY_BYTES} bytes"
        )
    try:
        return json.loads(raw), None
    except ValueError:
        return None, api_error(400, "validation_failed", "request body must be JSON")


def _peer(request: Request) -> str:
    client = request.scope.get("client")
    return client[0] if client else "unknown"


async def pair(request: Request) -> Response:
    """Exchange a one-time pairing code for a bridge credential.

    The single-use code IS the credential for this call; it is still
    rate-limited and Origin/Host-validated by the middleware.
    """
    state: BridgeState = request.app.state.bridge
    if not state.pair_limiter.take():
        return api_error(
            429, "rate_limited", "too many pairing attempts, try again later", retryable=True
        )
    wrong_type = _require_json(request)
    if wrong_type:
        return wrong_type
    body, err = await _read_json(request)
    if err:
        return err
    if not isinstance(body, dict):
        return api_error(400, "validation_failed", "body must be a JSON object")

    code = body.get("code")
    kind = body.get("kind", "bridge")
    display_name = body.get("displayName")
    if not isinstance(code, str) or not (6 <= len(code) <= 32):
        return api_error(400, "validation_failed", "code must be 6-32 characters")
    if kind not in ("bridge", "vscode", "chrome", "cli", "desktop"):
        return api_error(400, "validation_failed", "invalid client kind")
    if not isinstance(display_name, str) or not (1 <= len(display_name) <= 128):
        return api_error(400, "validation_failed", "displayName must be 1-128 characters")

    try:
        result = await anyio.to_thread.run_sync(
            state.api_client.exchange_pairing_code, code, kind, display_name
        )
    except BridgeApiError as exc:
        status = exc.status if 400 <= exc.status < 600 else 502
        log.warning("pairing_exchange_failed", code=exc.code, http_status=exc.status)
        return api_error(
            status,
            exc.code if exc.code in _API_ERROR_CODES else "internal",
            exc.message,
            retryable=exc.retryable,
        )

    state.config.workspaceId = str(result["workspaceId"])
    state.config.workspaceRoot = str(result["workspaceRoot"])
    state.config.clientId = str(result["clientId"])
    state.config.clientToken = str(result["clientToken"])
    scopes = result.get("scopes")
    state.config.scopes = [str(s) for s in scopes] if isinstance(scopes, list) else []
    save_config(state.config, state.data_dir)
    log.info(
        "bridge_paired",
        workspaceId=state.config.workspaceId,
        clientId=state.config.clientId,
        scopes=state.config.scopes,
    )
    return JSONResponse(
        {
            "workspaceId": state.config.workspaceId,
            "clientId": state.config.clientId,
            "scopes": state.config.scopes,
        }
    )


_API_ERROR_CODES = frozenset(
    {
        "unauthorized",
        "forbidden",
        "not_found",
        "validation_failed",
        "conflict",
        "unsupported_schema_version",
        "unsupported_event_type",
        "rate_limited",
        "approval_required",
        "workspace_boundary_violation",
        "internal",
    }
)


async def _forward_or_buffer(
    state: BridgeState, events: list[dict[str, Any]]
) -> dict[str, Any]:
    """Forward to the API; on retryable failure (or unpaired) queue offline.

    Returns `{accepted, duplicates, rejected}` and/or `{queued}`.
    Permanent API failures (e.g. 401) raise — they must not be buffered, since
    they will never succeed until the bridge is re-paired.
    """
    if not state.config.paired:
        state.buffer.append_many(events)
        return {"queued": len(events)}
    try:
        result = await anyio.to_thread.run_sync(
            state.api_client.ingest, events, state.config.clientToken or ""
        )
    except BridgeApiError as exc:
        if exc.retryable:
            state.buffer.append_many(events)
            log.warning("ingest_buffered_offline", count=len(events), code=exc.code)
            return {"queued": len(events)}
        log.error("ingest_permanent_failure", code=exc.code, count=len(events))
        raise
    return {
        "accepted": result["accepted"],
        "duplicates": result["duplicates"],
        "rejected": result["rejected"],
    }


async def _broadcast(state: BridgeState, message: dict[str, Any]) -> None:
    if not state.live_clients:
        return
    dead: list[WebSocket] = []
    for ws in list(state.live_clients):
        try:
            await ws.send_json(message)
        except Exception:  # noqa: BLE001 - dead/broken sockets are dropped
            dead.append(ws)
    for ws in dead:
        state.live_clients.discard(ws)


async def events(request: Request) -> Response:
    state: BridgeState = request.app.state.bridge

    local_token = request.headers.get("x-chronos-local-token")
    if not local_token or not hmac.compare_digest(local_token, state.config.localToken):
        return api_error(401, "unauthorized", "missing or invalid local token")

    ts_raw = request.headers.get("x-chronos-timestamp")
    if ts_raw is None:
        return api_error(400, "validation_failed", "missing X-Chronos-Timestamp header")
    ts_raw = ts_raw.strip()
    try:
        ts_value = int(ts_raw)
    except ValueError:
        return api_error(400, "validation_failed", "X-Chronos-Timestamp must be epoch seconds")
    now = time.time()
    if abs(ts_value - int(now)) > REPLAY_WINDOW_S:
        return api_error(
            409, "conflict", "X-Chronos-Timestamp outside the replay window", retryable=False
        )
    state.prune_nonces(now)
    if ts_raw in state.nonces:
        return api_error(409, "conflict", "replayed X-Chronos-Timestamp", retryable=False)
    state.nonces[ts_raw] = now + NONCE_TTL_S

    wrong_type = _require_json(request)
    if wrong_type:
        return wrong_type
    body, err = await _read_json(request)
    if err:
        return err

    if isinstance(body, dict) and "events" in body:
        incoming = body.get("events")
    elif isinstance(body, list):  # tolerate a bare array batch
        incoming = body
    else:
        return api_error(400, "validation_failed", 'body must be {"events": [...]}')
    if not isinstance(incoming, list):
        return api_error(400, "validation_failed", "events must be an array")
    if len(incoming) > MAX_BATCH:
        return api_error(400, "validation_failed", f"batch exceeds {MAX_BATCH} events")

    valid: list[dict[str, Any]] = []
    rejected: list[dict[str, Any]] = []
    for event in incoming:
        problem = validate_event(event)
        if problem is not None:
            rejected.append(problem)
            continue
        value, redacted, _hits = redact_payload(event.get("payload"))
        event["payload"] = value
        if redacted:
            meta = event.get("meta")
            if isinstance(meta, dict):
                meta["redacted"] = True
            else:
                event["meta"] = {"redacted": True}
        valid.append(event)

    result: dict[str, Any] = {"accepted": 0, "duplicates": 0, "rejected": rejected, "queued": 0}
    if valid:
        try:
            forwarded = await _forward_or_buffer(state, valid)
        except BridgeApiError:
            return api_error(
                502,
                "unauthorized",
                "API rejected the bridge credential; re-pair the bridge",
                retryable=False,
            )
        result.update(forwarded)
        result["rejected"] = rejected + list(result.get("rejected") or [])
        await _broadcast(state, {"kind": "events", "events": valid})

    status = 202 if result.get("queued", 0) > 0 else 200
    return JSONResponse(result, status_code=status)


async def sync_buffer(state: BridgeState) -> dict[str, int]:
    """Forward buffered events to the API in batches of ≤100; ack on success.

    Stops on the first retryable failure (keeps events) or permanent failure
    (logged; keeps events — re-pair required). Never loops forever.
    """
    totals = {"forwarded": 0, "accepted": 0, "duplicates": 0, "rejected": 0}
    if not state.config.paired:
        return totals
    while True:
        batch = state.buffer.pop_batch(MAX_BATCH)
        if not batch:
            break
        try:
            result = await anyio.to_thread.run_sync(
                state.api_client.ingest, batch, state.config.clientToken or ""
            )
        except BridgeApiError as exc:
            log.warning(
                "sync_pass_stopped",
                code=exc.code,
                retryable=exc.retryable,
                pending=len(state.buffer),
            )
            break
        ids = [str(event.get("eventId", "")) for event in batch]
        state.buffer.ack(ids)
        totals["forwarded"] += len(batch)
        totals["accepted"] += int(result.get("accepted", 0))
        totals["duplicates"] += int(result.get("duplicates", 0))
        rejected = result.get("rejected")
        totals["rejected"] += len(rejected) if isinstance(rejected, list) else 0
    return totals


async def _sync_loop(state: BridgeState) -> None:
    while True:
        await asyncio.sleep(5)
        try:
            if state.config.paired and len(state.buffer) > 0:
                await sync_buffer(state)
        except Exception:  # pragma: no cover - background loop must never die
            log.exception("sync_pass_failed")


async def live(websocket: WebSocket) -> None:
    """WebSocket fan-out of accepted events; auth via ?token=<localToken>."""
    state: BridgeState = websocket.app.state.bridge
    token = websocket.query_params.get("token") or ""
    if not token or not hmac.compare_digest(token, state.config.localToken):
        await websocket.close(code=WS_CLOSE_BAD_TOKEN)
        return
    origin = websocket.headers.get("origin")
    if origin is not None and origin not in state.allowed_origins:
        await websocket.close(code=WS_CLOSE_BAD_ORIGIN)
        return
    await websocket.accept()
    state.live_clients.add(websocket)
    try:
        while True:
            message = await websocket.receive()
            if message["type"] == "websocket.disconnect":
                break
    except WebSocketDisconnect:
        pass
    finally:
        state.live_clients.discard(websocket)
