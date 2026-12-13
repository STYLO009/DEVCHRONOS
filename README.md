# DevChronos AI

Local-first, agentic AI developer ecosystem: cross-platform developer intelligence with
persistent development memory (DevTime), automated failure investigation, approved
execution, verification, and selective state restoration.

> **Status: Milestone 1 (Foundation) implemented.** See `TASKS.md` for the current
> milestone and real test results. Nothing in this repository claims to work until
> `TASKS.md` says its acceptance tests passed.

## What it is (and is not)

DevChronos is **not** a chatbot, autocomplete plugin, or decorative dashboard. It:

1. Captures real failures from VS Code, Chrome, and the CLI (with consent).
2. Collects environment evidence through a loopback-only local bridge.
3. Diagnoses with an evidence-backed LangGraph workflow (facts vs hypotheses).
4. Proposes a specific corrective action and waits for **your approval**.
5. Executes it under a permission engine, verifies the original failure is gone.
6. Stores the verified solution in DevTime memory and shows the full timeline.
7. Lets you selectively restore earlier file states without destroying newer work.

## Repository layout

```
apps/web               Next.js 16 (UI + /api/v1 control-plane API)
services/ai-engine     FastAPI + LangGraph diagnostic workflow (uv project)
services/local-bridge  Loopback-only local agent: capture, inspect, execute (uv workspace)
packages/cli           chronos CLI (Typer, uv workspace)
packages/protocol      Event/API contracts (JSON Schema → zod + pydantic)
packages/ui, config    Shared UI components and lint/tsconfig
extensions/vscode      VS Code extension
extensions/chrome      Chrome MV3 side-panel extension
infrastructure         Docker Compose (PostgreSQL, Qdrant)
evaluations            Failure scenarios + AI evaluation metrics
tests                  Integration and Playwright end-to-end tests
docs                   Architecture, data model, protocol, threat model, milestones
```

## Documentation map

| Doc | Content |
|---|---|
| `AGENTS.md` | Binding instructions for AI agent sessions |
| `ARCHITECTURE.md` | System boundaries, runtime decisions, dependency pins |
| `docs/DATA-MODEL.md` | PostgreSQL schema + Qdrant collections |
| `docs/EVENT-PROTOCOL.md` | Event envelope, types, transports, approval lifecycle |
| `docs/THREAT-MODEL.md` | Assets, boundaries, threats, mitigations, verification |
| `docs/MILESTONES.md` | M1–M6 scope + acceptance tests (incl. 12-step DoD) |
| `docs/UNCERTAINTIES.md` | Open technical risks (resolve before/while implementing) |
| `docs/DECISIONS.md` | ADR log |
| `TASKS.md` | Session log: done / not done / real test results / next steps |

## Toolchain (verified 2026-12-13 on this machine)

- Node 24.18, npm 11.16, Bun 1.4.2 (pinned via `packageManager`), Git 2.55
- Python 3.12/3.13/3.14 via `py` launcher, `uv` 0.11.32
- Docker Desktop 29.8 — Postgres 17 (`127.0.0.1:5435`) + Qdrant (`127.0.0.1:6336/6337`)
  containers (U-1 resolved, ADR-0014; ports offset to avoid machine-local conflicts)
- Ollama 0.40.22 with `qwen2.5:3b`, `qwen2.5-coder`
- VS Code 1.150

Exact dependency versions: `ARCHITECTURE.md` §5. Lockfiles are committed; upgrades need
an ADR entry.

## Quickstart

Prerequisites: Node 24+, Bun 1.4+ (`bun install`), Python 3.12+, `uv`, Docker Desktop.

```bash
# 1. Data stores (loopback-only). Copy infrastructure/.env.example to .env first
#    if you have not — ports/credentials live there (ADR-0014).
docker compose --env-file .env -f infrastructure/docker-compose.yml up -d

# 2. JS + Python dependencies
bun install
uv sync

# 3. Web app environment (apps/web/.env — gitignored)
#    DATABASE_URL=postgresql://devchronos:<password>@127.0.0.1:5435/devchronos
#    AUTH_SECRET=<openssl rand -base64 32>

# 4. Database schema
bun run --filter @devchronos/web migrate:deploy

# 5. Run the web app → http://127.0.0.1:3000 → register → create a workspace
bun run --filter @devchronos/web dev

# 6. Pair the local bridge (generate a pairing code in the UI first)
uv run devchronos-bridge pair --code XXXX-XXXX-XXXX
uv run devchronos-bridge serve        # loopback-only event capture on :7749
```

Checks (what CI runs on Windows + Linux):

```bash
bun run typecheck && bun run lint && bun run test && bun run build
bun run protocol:check    # zod → JSON Schema/pydantic drift gate
uv run pytest && uv run ruff check .
```

## Development principles

Functional over simulated. One vertical workflow at a time. Tests before claims.
Loopback-only, approval-gated, secret-redacted by default. Update `TASKS.md` every
session.
