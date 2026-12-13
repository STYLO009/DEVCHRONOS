"""Deterministic, read-only host inspection (ports / processes / git / runtimes).

Hard rules (docs/THREAT-MODEL.md B2):
- argv arrays only — never shell strings; `subprocess.run([...], shell=False)`;
- every subprocess has a timeout (10 s) and an output cap (~64 KB);
- failures are reported as data (`{git: false, reason: ...}`, `version: absent`),
  never raised to the caller.
"""

from __future__ import annotations

import os
import re
import shutil
import socket
import subprocess
import sys
from pathlib import Path
from typing import Any

import psutil
import structlog

log = structlog.get_logger(__name__)

RUN_TIMEOUT_S = 10
RUN_OUTPUT_CAP = 64 * 1024
CMDLINE_CAP = 500
DISCOVER_SKIP_DIRS = frozenset(
    {"node_modules", ".git", ".venv", "dist", "build", "__pycache__", "target"}
)
DISCOVER_MAX_RESULTS = 200


def _run(argv: list[str], *, cwd: str | Path | None = None) -> tuple[bool, str, str]:
    """Run an argv array with timeout + output caps. Never raises."""
    try:
        proc = subprocess.run(
            argv,
            cwd=str(cwd) if cwd else None,
            check=False,
            shell=False,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=RUN_TIMEOUT_S,
        )
    except FileNotFoundError:
        return False, "", "not_found"
    except subprocess.TimeoutExpired:
        return False, "", "timeout"
    except OSError as exc:
        return False, "", type(exc).__name__
    out = (proc.stdout or "")[:RUN_OUTPUT_CAP]
    err = (proc.stderr or "")[:RUN_OUTPUT_CAP]
    return proc.returncode == 0, out, err


# --------------------------------------------------------------------------- #
# Ports
# --------------------------------------------------------------------------- #


def _conn_protocol(conn: Any) -> str:
    is_udp = conn.type == socket.SOCK_DGRAM
    laddr = getattr(conn, "laddr", None) or getattr(conn, "raddr", None)
    is_v6 = bool(laddr) and ":" in str(getattr(laddr, "ip", ""))
    if is_udp:
        return "udp6" if is_v6 else "udp"
    return "tcp6" if is_v6 else "tcp"


def list_ports() -> list[dict[str, Any]]:
    """Inet sockets with owning pid/process where attribution succeeds.

    `confidence` is "low" when the pid or process name could not be resolved
    (Windows can deny attribution for elevated/protected processes).
    """
    try:
        connections = psutil.net_connections(kind="inet")
    except (psutil.AccessDenied, PermissionError) as exc:
        log.warning("net_connections_denied", error=type(exc).__name__)
        connections = list(psutil.Process().net_connections(kind="inet"))

    results: list[dict[str, Any]] = []
    for conn in connections:
        laddr = getattr(conn, "laddr", None)
        if not laddr:
            continue
        port = int(laddr.port)
        pid = getattr(conn, "pid", None)
        process_name: str | None = None
        if pid:
            try:
                process_name = psutil.Process(pid).name()
            except (psutil.NoSuchProcess, psutil.AccessDenied, psutil.ZombieProcess):
                process_name = None
        confidence = "high" if pid and process_name else "low"
        results.append(
            {
                "port": port,
                "pid": pid,
                "processName": process_name,
                "protocol": _conn_protocol(conn),
                "status": str(getattr(conn, "status", "") or ""),
                "confidence": confidence,
            }
        )
    results.sort(key=lambda item: (item["port"], item["pid"] or 0, item["protocol"]))
    return results


# --------------------------------------------------------------------------- #
# Processes
# --------------------------------------------------------------------------- #


def list_processes(limit: int = 50) -> list[dict[str, Any]]:
    """Top processes by resident memory (real cpu% sampled non-blocking)."""
    try:
        psutil.cpu_percent(interval=None)  # prime the per-process counters
    except (psutil.Error, OSError) as exc:
        log.debug("cpu_percent_prime_failed", error=type(exc).__name__)
    rows: list[dict[str, Any]] = []
    for proc in psutil.process_iter(["pid", "name", "cmdline", "memory_info", "cpu_percent"]):
        info = proc.info
        memory_info = info.get("memory_info")
        rss = int(getattr(memory_info, "rss", 0) or 0)
        cmdline_list = info.get("cmdline") or []
        cmdline = " ".join(str(part) for part in cmdline_list)
        rows.append(
            {
                "pid": info.get("pid"),
                "name": info.get("name") or "",
                "cmdline": cmdline[:CMDLINE_CAP],
                "rssMb": round(rss / (1024 * 1024), 2),
                "cpuPercent": float(info.get("cpu_percent") or 0.0),
            }
        )
    rows.sort(key=lambda row: (-(row["rssMb"] or 0), row["pid"] or 0))
    return rows[:limit]


# --------------------------------------------------------------------------- #
# Git
# --------------------------------------------------------------------------- #


def _parse_porcelain(output: str) -> tuple[str | None, list[dict[str, str]], bool]:
    """Parse `git status --porcelain=v1 -b` → (branch, files, dirty)."""
    lines = [line for line in output.splitlines() if line.strip()]
    branch: str | None = None
    files: list[dict[str, str]] = []
    for index, line in enumerate(lines):
        if index == 0 and line.startswith("## "):
            header = line[3:]
            if header.startswith("No commits yet on "):
                branch = header[len("No commits yet on ") :]
            else:
                branch = header.split("...")[0].strip()
            continue
        if len(line) < 3:
            continue
        status = line[:2].strip()
        path = line[3:].strip()
        if " -> " in path:
            path = path.split(" -> ", 1)[1].strip()
        files.append({"path": path, "status": status})
    return branch, files, bool(files)


def git_info(root: str | Path) -> dict[str, Any]:
    """Read-only git state of `root`. Non-git dirs → {"git": false, ...}."""
    root_path = Path(root)
    if not root_path.is_dir():
        return {"git": False, "reason": "not_a_directory"}
    if shutil.which("git") is None:
        return {"git": False, "reason": "git_not_installed"}

    ok, out, _err = _run(["git", "-C", str(root_path), "status", "--porcelain=v1", "-b"])
    if not ok:
        return {"git": False, "reason": "not_a_repository"}

    branch, files, dirty = _parse_porcelain(out)
    head_sha: str | None = None
    ok, out, _err = _run(["git", "-C", str(root_path), "rev-parse", "HEAD"])
    if ok and out.strip():
        head_sha = out.strip().splitlines()[0]

    subject: str | None = None
    ok, out, _err = _run(["git", "-C", str(root_path), "log", "-1", "--format=%s"])
    if ok and out.strip():
        subject = out.strip().splitlines()[0]

    return {
        "git": True,
        "branch": branch,
        "headSha": head_sha,
        "commitSubject": subject,
        "dirty": dirty,
        "files": files,
    }


# --------------------------------------------------------------------------- #
# Runtimes
# --------------------------------------------------------------------------- #

_VERSION_PREFIXES = {
    "git": re.compile(r"^git version\s+"),
    "node": re.compile(r"^v"),
    "python": re.compile(r"^Python\s+"),
    "py": re.compile(r"^Python\s+"),
    "docker": re.compile(r"^Docker version\s+"),
}


def _tool_version(tool: str, argv: list[str]) -> str | None:
    ok, out, _err = _run(argv)
    if not ok:
        return None
    first = out.strip().splitlines()[0].strip() if out.strip() else ""
    if not first:
        return None
    prefix = _VERSION_PREFIXES.get(tool)
    if prefix:
        first = prefix.sub("", first)
    return first or None


def runtime_versions() -> list[dict[str, Any]]:
    """Detect present development tools; absent tools get no `version` key."""
    checks: list[tuple[str, list[list[str]]]] = [
        ("node", [["node", "--version"]]),
        ("python", [["python", "--version"], ["py", "--version"]]),
        ("git", [["git", "--version"]]),
        ("docker", [["docker", "--version"]]),
    ]
    results: list[dict[str, Any]] = []
    for tool, attempts in checks:
        version: str | None = None
        for argv in attempts:
            if shutil.which(argv[0]) is None:
                continue
            version = _tool_version(tool, argv)
            if version:
                break
        entry: dict[str, Any] = {"tool": tool}
        if version:
            entry["version"] = version
        results.append(entry)
    return results


# --------------------------------------------------------------------------- #
# Workspace discovery
# --------------------------------------------------------------------------- #


def discover_workspaces(root: str | Path, max_depth: int = 2) -> list[str]:
    """Directories under `root` (depth ≤ max_depth) that contain `.git`."""
    root_path = Path(root)
    if not root_path.is_dir():
        return []
    found: list[str] = []

    def consider(directory: Path) -> None:
        if len(found) >= DISCOVER_MAX_RESULTS:
            return
        if (directory / ".git").exists():
            found.append(str(directory))

    consider(root_path)
    base_depth = len(root_path.parts)
    for current, dirs, _files in os.walk(root_path, topdown=True, followlinks=False):
        current_path = Path(current)
        depth = len(current_path.parts) - base_depth
        if depth >= max_depth:
            dirs[:] = []
            continue
        kept = []
        for name in sorted(dirs):
            if name in DISCOVER_SKIP_DIRS or name.startswith("."):
                continue
            kept.append(name)
            if len(found) >= DISCOVER_MAX_RESULTS:
                break
        dirs[:] = kept
        for name in dirs:
            consider(current_path / name)
            if len(found) >= DISCOVER_MAX_RESULTS:
                break
    found.sort()
    return found[:DISCOVER_MAX_RESULTS]


# --------------------------------------------------------------------------- #
# Evidence bundle
# --------------------------------------------------------------------------- #


def workspace_evidence(root: str | Path) -> dict[str, Any]:
    """Environment evidence for a workspace root (AT-1.7 collector)."""
    return {
        "root": str(Path(root)),
        "git": git_info(root),
        "runtimes": runtime_versions(),
        "ports": list_ports(),
    }


def current_platform() -> dict[str, str]:
    return {"system": sys.platform, "python": sys.version.split()[0]}
