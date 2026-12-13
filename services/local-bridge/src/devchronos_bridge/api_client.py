"""HTTP client for the Next.js control-plane API (`/api/v1/...`).

Error shape follows docs/EVENT-PROTOCOL.md §6: `{"error": {code, message, ...}}`.
All failures are mapped to typed exceptions carrying a machine code and a
`retryable` flag so the ingest path can decide between offline buffering
(retryable) and surfacing a permanent failure (e.g. 401 → re-pair required).

The httpx transport is injectable so tests can mock the API with
`httpx.MockTransport`.
"""

from __future__ import annotations

from typing import Any, Self

import httpx
import structlog

log = structlog.get_logger(__name__)

PAIRING_KINDS = ("bridge", "vscode", "chrome", "cli", "desktop")


class BridgeApiError(Exception):
    """API returned an error body or an unexpected status."""

    def __init__(
        self,
        code: str,
        message: str,
        *,
        status: int = 0,
        retryable: bool = False,
    ) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message
        self.status = status
        self.retryable = retryable


class BridgeTransportError(BridgeApiError):
    """Network/timeout failure reaching the API — always retryable."""

    def __init__(self, message: str) -> None:
        super().__init__("transport_error", message, status=0, retryable=True)


class ApiClient:
    def __init__(
        self,
        base_url: str,
        transport: httpx.BaseTransport | None = None,
        timeout: float = 10.0,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self._client = httpx.Client(
            base_url=self.base_url,
            transport=transport,
            timeout=timeout,
        )

    def close(self) -> None:
        self._client.close()

    def __enter__(self) -> Self:
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()

    # ------------------------------------------------------------------ #

    @staticmethod
    def _parse_error(response: httpx.Response) -> BridgeApiError:
        code = "internal"
        message = f"API returned HTTP {response.status_code}"
        try:
            body = response.json()
            err = body.get("error") if isinstance(body, dict) else None
            if isinstance(err, dict):
                code = str(err.get("code") or code)
                message = str(err.get("message") or message)
        except ValueError:
            pass
        status = response.status_code
        retryable = status in (408, 425, 429) or status >= 500
        return BridgeApiError(code, message, status=status, retryable=retryable)

    def _request(self, method: str, url: str, **kwargs: Any) -> httpx.Response:
        try:
            return self._client.request(method, url, **kwargs)
        except httpx.HTTPError as exc:
            raise BridgeTransportError(f"{type(exc).__name__}: {exc}") from exc

    # ------------------------------------------------------------------ #

    def exchange_pairing_code(
        self,
        code: str,
        kind: str = "bridge",
        display_name: str = "bridge",
    ) -> dict[str, Any]:
        """POST /api/v1/pairing/exchange → pairing result (201).

        Returns `{workspaceId, workspaceRoot, clientId, clientToken, scopes,
        expiresAt}`. Raises BridgeApiError / BridgeTransportError.
        """
        response = self._request(
            "POST",
            "/api/v1/pairing/exchange",
            json={"code": code, "kind": kind, "displayName": display_name},
        )
        if response.status_code != 201:
            raise self._parse_error(response)
        try:
            body = response.json()
        except ValueError as exc:
            raise BridgeApiError(
                "internal", "pairing exchange returned non-JSON body", status=201
            ) from exc
        required = ("workspaceId", "workspaceRoot", "clientId", "clientToken", "scopes")
        if not isinstance(body, dict) or any(k not in body for k in required):
            raise BridgeApiError(
                "internal", "pairing exchange returned an incomplete result", status=201
            )
        return body

    def ingest(self, events: list[dict[str, Any]], token: str) -> dict[str, Any]:
        """POST /api/v1/events with bearer token → `{accepted, duplicates, rejected}`.

        401 is a permanent failure (retryable=False); transport errors and 5xx
        are retryable so callers buffer instead of dropping.
        """
        response = self._request(
            "POST",
            "/api/v1/events",
            headers={"Authorization": f"Bearer {token}"},
            json={"events": events},
        )
        if response.status_code == 401:
            err = self._parse_error(response)
            raise BridgeApiError(
                "unauthorized",
                err.message,
                status=401,
                retryable=False,
            )
        if response.status_code != 200:
            raise self._parse_error(response)
        try:
            body = response.json()
        except ValueError as exc:
            raise BridgeApiError("internal", "ingest returned non-JSON body", status=200) from exc
        if not isinstance(body, dict) or "accepted" not in body or "duplicates" not in body:
            raise BridgeApiError("internal", "ingest returned an incomplete result", status=200)
        rejected = body.get("rejected")
        return {
            "accepted": int(body.get("accepted") or 0),
            "duplicates": int(body.get("duplicates") or 0),
            "rejected": rejected if isinstance(rejected, list) else [],
        }
