"""AT-1.7: the bridge inspects real ports/processes/git on this machine."""

from __future__ import annotations

import os
import re
import socket
import subprocess
from pathlib import Path

from devchronos_bridge.inspect import (
    discover_workspaces,
    git_info,
    list_ports,
    list_processes,
    runtime_versions,
    workspace_evidence,
)


def _git(args: list[str], cwd: Path) -> None:
    subprocess.run(
        ["git", *args],
        cwd=str(cwd),
        shell=False,
        capture_output=True,
        text=True,
        timeout=30,
        check=True,
    )


def test_list_ports_sees_own_listener() -> None:
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    sock.listen(1)
    own_port = int(sock.getsockname()[1])
    try:
        ports = list_ports()
        assert ports, "list_ports returned no sockets at all"
        mine = [p for p in ports if p["port"] == own_port]
        assert mine, f"own listening port {own_port} not visible"
        assert any(p["pid"] == os.getpid() for p in mine), "current python pid not attributed"
        assert all(p["protocol"] in {"tcp", "tcp6", "udp", "udp6"} for p in ports)
        assert all(p["confidence"] in {"high", "low"} for p in ports)
        assert all(isinstance(p["port"], int) for p in ports)

        # Ground-truth cross-check against netstat (AT-1.7).
        try:
            proc = subprocess.run(
                ["netstat", "-ano"],
                shell=False,
                check=False,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=15,
            )
        except (OSError, subprocess.TimeoutExpired):
            return
        if proc.returncode == 0 and proc.stdout:
            needle = f":{own_port}"
            assert any(
                needle in line and "LISTENING" in line for line in proc.stdout.splitlines()
            ), f"netstat does not show listening port {own_port}"
    finally:
        sock.close()


def test_list_processes_includes_current_python() -> None:
    # Generous limit: the assertion is about attribution, not the CLI default.
    procs = list_processes(limit=10_000)
    assert procs, "list_processes returned nothing"
    assert any(p["pid"] == os.getpid() for p in procs)
    assert all(len(p["cmdline"]) <= 500 for p in procs)
    assert all("rssMb" in p and "cpuPercent" in p for p in procs)
    rss = [p["rssMb"] for p in procs]
    assert rss == sorted(rss, reverse=True), "not sorted by memory desc"


def test_git_info_reports_branch_and_dirty_state(tmp_path: Path) -> None:
    repo = tmp_path / "repo"
    repo.mkdir()
    _git(["init", str(repo)], cwd=tmp_path)
    (repo / "hello.txt").write_text("hello\n", encoding="utf-8")
    _git(["add", "hello.txt"], cwd=repo)
    _git(
        [
            "-c",
            "user.email=bridge@test",
            "-c",
            "user.name=bridge-test",
            "commit",
            "-m",
            "initial",
        ],
        cwd=repo,
    )

    info = git_info(repo)
    assert info["git"] is True
    assert info["branch"], "branch not reported"
    assert re.fullmatch(r"[0-9a-f]{40,64}", info["headSha"] or ""), info
    assert info["dirty"] is False
    assert info["files"] == []
    assert info["commitSubject"] == "initial"

    # Ground truth: branch must match `git branch --show-current` (skipped when
    # git refuses to name an unborn branch — HEAD parsing is then the truth).
    out = subprocess.run(
        ["git", "-C", str(repo), "branch", "--show-current"],
        shell=False,
        capture_output=True,
        text=True,
        timeout=10,
        check=True,
    ).stdout.strip()
    if out:
        assert info["branch"] == out

    (repo / "hello.txt").write_text("changed\n", encoding="utf-8")
    dirty = git_info(repo)
    assert dirty["dirty"] is True
    assert any(f["path"] == "hello.txt" for f in dirty["files"])


def test_git_info_tolerates_non_repo(tmp_path: Path) -> None:
    plain = tmp_path / "plain"
    plain.mkdir()
    info = git_info(plain)
    assert info["git"] is False
    assert info["reason"] in {"not_a_repository", "git_not_installed"}

    missing = git_info(tmp_path / "does-not-exist")
    assert missing["git"] is False


def test_runtime_versions_reports_real_git() -> None:
    versions = runtime_versions()
    tools = {entry["tool"]: entry for entry in versions}
    assert set(tools) == {"node", "python", "git", "docker"}
    git_version = tools["git"].get("version")
    assert git_version, "git not detected"
    assert re.search(r"\d+\.\d+", git_version), git_version
    # Absent tools are reported as absent, not as errors.
    for entry in versions:
        assert "tool" in entry


def test_discover_workspaces_finds_repo_skips_node_modules(tmp_path: Path) -> None:
    repo = tmp_path / "proj"
    repo.mkdir()
    _git(["init", str(repo)], cwd=tmp_path)

    # A decoy repo hidden inside node_modules must never be returned.
    decoy = tmp_path / "node_modules" / "pkg"
    decoy.mkdir(parents=True)
    (decoy / ".git").mkdir()

    nested = tmp_path / "inner" / "deep"
    nested.mkdir(parents=True)
    _git(["init", str(nested)], cwd=tmp_path / "inner")

    found = discover_workspaces(tmp_path, max_depth=2)
    assert str(repo) in found, found
    assert str(nested) in found, found
    assert not any("node_modules" in path for path in found), found
    assert found == sorted(found)


def test_workspace_evidence_bundle(tmp_path: Path) -> None:
    repo = tmp_path / "evi"
    repo.mkdir()
    _git(["init", str(repo)], cwd=tmp_path)
    evidence = workspace_evidence(repo)
    assert evidence["root"] == str(repo)
    assert evidence["git"]["git"] is True
    assert evidence["runtimes"]
    assert isinstance(evidence["ports"], list) and evidence["ports"]
