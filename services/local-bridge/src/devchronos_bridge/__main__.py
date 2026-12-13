"""`devchronos-bridge` command line.

Subcommands:
  serve    run the loopback bridge server (127.0.0.1 only)
  pair     exchange a one-time pairing code and persist config.json
  inspect  read-only host inspection (ports/processes/git/versions/evidence)
  status   report pairing state (no secrets)

Exit codes: 0 = ok, 1 = findings/error, 2 = usage error (argparse default).
"""

from __future__ import annotations

import argparse
import json
import logging
import sys
from collections.abc import Sequence
from pathlib import Path
from typing import Any

import structlog

from . import __version__
from .api_client import ApiClient, BridgeApiError
from .config import (
    load_config,
    load_or_create_config,
    resolve_api_url,
    resolve_data_dir,
    resolve_port,
    save_config,
)
from .inspect import (
    discover_workspaces,
    git_info,
    list_ports,
    list_processes,
    runtime_versions,
    workspace_evidence,
)

EXIT_OK = 0
EXIT_FINDINGS = 1
EXIT_USAGE = 2


def configure_logging(level: int = logging.INFO) -> None:
    structlog.configure(
        processors=[
            structlog.contextvars.merge_contextvars,
            structlog.processors.add_log_level,
            structlog.processors.TimeStamper(fmt="iso", utc=True),
            structlog.processors.StackInfoRenderer(),
            structlog.processors.format_exc_info,
            structlog.processors.JSONRenderer(),
        ],
        wrapper_class=structlog.make_filtering_bound_logger(level),
        logger_factory=structlog.PrintLoggerFactory(sys.stderr),
        cache_logger_on_first_use=True,
    )


def _print_json(payload: Any, *, stream: Any = sys.stdout) -> None:
    print(json.dumps(payload, indent=2, ensure_ascii=False), file=stream)


# --------------------------------------------------------------------------- #
# Commands
# --------------------------------------------------------------------------- #


def cmd_serve(args: argparse.Namespace) -> int:
    import uvicorn

    from .server import create_app

    configure_logging()
    port = resolve_port(args.port)
    data_dir = resolve_data_dir(args.data_dir)
    api_url = resolve_api_url(args.api_url)
    app = create_app(data_dir=data_dir, port=port, api_url=api_url)
    structlog.get_logger(__name__).info(
        "bridge_starting", host="127.0.0.1", port=port, apiUrl=api_url, dataDir=str(data_dir)
    )
    try:
        uvicorn.run(app, host="127.0.0.1", port=port, log_level="info")
    except KeyboardInterrupt:
        return EXIT_OK
    return EXIT_OK


def cmd_pair(args: argparse.Namespace) -> int:
    configure_logging()
    data_dir = resolve_data_dir(args.data_dir)
    api_url = resolve_api_url(args.api_url)
    config = load_or_create_config(data_dir)
    client = ApiClient(api_url)
    try:
        result = client.exchange_pairing_code(args.code, args.kind, args.display_name)
    except BridgeApiError as exc:
        _print_json(
            {"error": {"code": exc.code, "message": exc.message, "retryable": exc.retryable}},
            stream=sys.stderr,
        )
        return EXIT_FINDINGS
    finally:
        client.close()

    config.workspaceId = str(result["workspaceId"])
    config.workspaceRoot = str(result["workspaceRoot"])
    config.clientId = str(result["clientId"])
    config.clientToken = str(result["clientToken"])
    scopes = result.get("scopes")
    config.scopes = [str(s) for s in scopes] if isinstance(scopes, list) else []
    save_config(config, data_dir)

    structlog.get_logger(__name__).info(
        "bridge_paired",
        workspaceId=config.workspaceId,
        clientId=config.clientId,
        scopes=config.scopes,
        dataDir=str(data_dir),
    )
    # The clientToken is persisted to config.json but never printed or logged.
    _print_json(
        {
            "workspaceId": config.workspaceId,
            "workspaceRoot": config.workspaceRoot,
            "clientId": config.clientId,
            "scopes": config.scopes,
            "dataDir": str(data_dir),
        }
    )
    return EXIT_OK


def cmd_inspect(args: argparse.Namespace) -> int:
    try:
        if args.inspect_cmd == "ports":
            _print_json(list_ports())
        elif args.inspect_cmd == "processes":
            _print_json(list_processes(limit=args.limit))
        elif args.inspect_cmd == "git":
            result = git_info(args.root)
            _print_json(result)
            return EXIT_OK if result.get("git") else EXIT_FINDINGS
        elif args.inspect_cmd == "versions":
            _print_json(runtime_versions())
        elif args.inspect_cmd == "evidence":
            _print_json(workspace_evidence(args.root))
        elif args.inspect_cmd == "discover":
            _print_json(
                {
                    "root": str(Path(args.root)),
                    "workspaces": discover_workspaces(args.root, max_depth=args.max_depth),
                }
            )
        else:  # pragma: no cover - argparse enforces choices
            return EXIT_USAGE
    except Exception as exc:  # noqa: BLE001 - CLI must report any error as JSON
        _print_json({"error": {"code": "internal", "message": f"{type(exc).__name__}: {exc}"}},
                    stream=sys.stderr)
        return EXIT_FINDINGS
    return EXIT_OK


def cmd_status(args: argparse.Namespace) -> int:
    data_dir = resolve_data_dir(args.data_dir)
    config = load_config(data_dir)
    payload: dict[str, Any] = {
        "paired": bool(config and config.paired),
        "dataDir": str(data_dir),
        "configExists": config is not None,
    }
    if config is not None:
        payload["workspaceId"] = config.workspaceId
        payload["workspaceRoot"] = config.workspaceRoot
        payload["clientId"] = config.clientId
        payload["scopes"] = config.scopes
    _print_json(payload)
    return EXIT_OK if payload["paired"] else EXIT_FINDINGS


# --------------------------------------------------------------------------- #
# Parser
# --------------------------------------------------------------------------- #


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="devchronos-bridge",
        description="DevChronos local bridge: loopback event capture, pairing and "
        "read-only host inspection.",
    )
    parser.add_argument("--version", action="version", version=f"%(prog)s {__version__}")
    sub = parser.add_subparsers(dest="command", required=True)

    serve = sub.add_parser("serve", help="run the bridge server on 127.0.0.1")
    serve.add_argument("--port", type=int, default=None, help="listen port (default: BRIDGE_PORT or 7749)")
    serve.add_argument("--api-url", default=None, help="Next API base URL (default: BRIDGE_API_URL)")
    serve.add_argument("--data-dir", default=None, help="data directory override")
    serve.set_defaults(func=cmd_serve)

    pair = sub.add_parser("pair", help="exchange a one-time pairing code with the API")
    pair.add_argument("--code", required=True, help="one-time pairing code from the web UI")
    pair.add_argument("--kind", default="bridge",
                      choices=["bridge", "vscode", "chrome", "cli", "desktop"])
    pair.add_argument("--display-name", default="devchronos-bridge",
                      help="human-readable client name (1-128 chars)")
    pair.add_argument("--api-url", default=None, help="Next API base URL")
    pair.add_argument("--data-dir", default=None, help="data directory override")
    pair.set_defaults(func=cmd_pair)

    inspect = sub.add_parser("inspect", help="read-only host inspection (JSON to stdout)")
    inspect_sub = inspect.add_subparsers(dest="inspect_cmd", required=True)

    inspect_sub.add_parser("ports", help="inet sockets with owning process (best effort)")
    procs = inspect_sub.add_parser("processes", help="top processes by memory")
    procs.add_argument("--limit", type=int, default=50)
    git = inspect_sub.add_parser("git", help="git state of a directory")
    git.add_argument("--root", default=".", help="workspace root (default: cwd)")
    inspect_sub.add_parser("versions", help="detect node/python/git/docker versions")
    evidence = inspect_sub.add_parser("evidence", help="git + runtimes + ports bundle")
    evidence.add_argument("--root", default=".", help="workspace root (default: cwd)")
    discover = inspect_sub.add_parser("discover", help="find git repos under a root")
    discover.add_argument("--root", default=".", help="root to scan (default: cwd)")
    discover.add_argument("--max-depth", type=int, default=2, help="scan depth (default: 2)")
    inspect.set_defaults(func=cmd_inspect)

    status = sub.add_parser("status", help="report pairing state (no secrets)")
    status.add_argument("--data-dir", default=None, help="data directory override")
    status.set_defaults(func=cmd_status)

    return parser


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(list(argv) if argv is not None else None)
    return int(args.func(args))


if __name__ == "__main__":
    sys.exit(main())
