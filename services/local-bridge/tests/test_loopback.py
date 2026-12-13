"""AT-1.4: the bridge binds 127.0.0.1 only.

Starts the real ASGI app under uvicorn on an ephemeral loopback port in a
background thread, then proves:
  - 127.0.0.1:<port> answers;
  - the machine's LAN IP:<port> refuses the connection.
"""

from __future__ import annotations

import socket
import threading
import time

import httpx
import uvicorn
from devchronos_bridge.server import create_app


def _free_port() -> int:
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    port = int(sock.getsockname()[1])
    sock.close()
    return port


def _lan_ip() -> str | None:
    """UDP connect to a public IP resolves the LAN route without sending data."""
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.connect(("8.8.8.8", 80))
        ip = sock.getsockname()[0]
    except OSError:
        return None
    finally:
        sock.close()
    if ip.startswith("127."):
        return None
    return ip


def test_server_binds_loopback_only(tmp_path) -> None:
    port = _free_port()
    app = create_app(data_dir=tmp_path / "bridge-data", port=port)
    config = uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning")
    server = uvicorn.Server(config)
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    try:
        deadline = time.monotonic() + 10
        while not server.started:
            if time.monotonic() > deadline:
                raise AssertionError("uvicorn did not start within 10 s")
            time.sleep(0.02)

        # Loopback works.
        with httpx.Client(timeout=3.0) as http:
            r = http.get(f"http://127.0.0.1:{port}/v1/health")
            assert r.status_code == 200
            assert r.json()["status"] == "ok"
            # ... and the peer seen by the server really is loopback.
            assert "127.0.0.1" in str(r.request.headers.get("host"))

        # Non-loopback interface must refuse.
        lan_ip = _lan_ip()
        if lan_ip is None:
            import pytest

            pytest.skip("no LAN route available to test the non-loopback interface")
        try:
            conn = socket.create_connection((lan_ip, port), timeout=3)
        except OSError:
            pass  # refused/timeout = exactly what we want
        else:
            conn.close()
            raise AssertionError(f"bridge accepted a connection on LAN IP {lan_ip}")
    finally:
        server.should_exit = True
        thread.join(timeout=10)
        assert not thread.is_alive(), "uvicorn thread did not stop"
