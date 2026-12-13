# DevChronos AI — Architecture and System Boundaries

> Status: **planning** (Milestone 1 not yet implemented). Verified against the local
> environment on 2026-12-13. Companion docs: `docs/DATA-MODEL.md`, `docs/EVENT-PROTOCOL.md`,
> `docs/THREAT-MODEL.md`, `docs/MILESTONES.md`, `docs/UNCERTAINTIES.md`, `docs/DECISIONS.md`.

## 1. System overview

```
┌──────────────────────────── Developer machine (loopback only) ───────────────────────────┐
│                                                                                          │
│  VS Code ext ──┐                    ┌──────────────────────┐                             │
│  Chrome MV3 ───┼── HTTP/WS ───────► │  services/local-bridge│──► snapshots (content-addr) │
│  packages/cli ─┘   (pairing token)  │  workspace discovery  │──► event journal (batched) │
│                                     │  process/port/git insp│                            │
│                                     │  approved exec (argv) │                            │
│                                     └──────────┬───────────┘                            │
│                                                │ loopback WS (live events)              │
│  apps/web (Next.js 16) ◄──────────────────────┘                                        │
│   ├─ UI (App Router, TanStack Query, Zustand)                                           │
│   └─ Control-plane API /api/v1 (REST + SSE) ───────────► PostgreSQL (Prisma)            │
│              │                                                              ▲           │
│              │ SSE stream (investigations)                                  │ journal   │
│              ▼                                                              │           │
│  services/ai-engine (FastAPI + LangGraph) ── read-only + approved tools ────┘           │
│   ├─ provider-independent LLM client (Ollama default / OpenRouter-compatible)           │
│   ├─ sentence-transformers embeddings                                                   │
│   └─ Qdrant (hybrid retrieval, workspace-scoped)                                        │
│                                                                                         │
│  (later) apps/desktop — Tauri shell hosting the same web UI                             │
└─────────────────────────────────────────────────────────────────────────────────────────┘
            │  GitHub App (webhooks + API, explicit approval for writes)
            ▼
        GitHub / external LLM providers (opt-in, sanitized payloads only)
```

## 2. System boundaries

| Boundary | What crosses it | Control |
|---|---|---|
| Extension → local bridge | sanitized events, context requests, action results | paired-client token, Origin check, rate limit, schema validation (Zod/Pydantic), loopback only |
| local bridge → Postgres/Next API | batched normalized events, snapshots metadata | workspace-scoped API key issued at workspace registration; idempotency by `eventId` |
| Next API → browser client | JSON/SSE responses | Auth.js session, RBAC-lite (owner per workspace), Zod-validated input |
| ai-engine → Postgres/Qdrant | reads/writes of investigations, memory records | service credential, workspace scoping on every query |
| ai-engine → LLM provider | sanitized prompts/evidence only | redaction pipeline, allowlist of fields per event type, local-first default (Ollama) |
| bridge → OS | argv-array subprocesses, file reads inside workspace roots | permission engine (outside the LLM), path/symlink checks, timeouts, output caps |
| bridge → GitHub (M5) | analysis reads; writes require approval | GitHub App installation tokens, scoped permissions, approval gate |

**Non-goals / explicit exclusions:** no remote shell, no cloud multi-tenancy in M1–M5,
no collection of unrelated browsing data (cookies, passwords, auth tokens), no automatic
training on unverified AI output.

## 3. Key runtime decisions

1. **Two-plane communication.** Control plane = Next.js REST + SSE (persistent data,
   investigations, checkpoints). Live plane = WebSocket served by the local bridge on
   `127.0.0.1` (terminal/file/process events, status heartbeats). The web app subscribes
   to both; TanStack Query owns the control plane, a small Zustand store mirrors live
   status.
2. **Bridge is the only process touching the OS.** Extensions and the CLI never execute
   workspace operations themselves; they report/ask, the bridge executes under the
   permission engine. This keeps one audit surface and one secret-redaction point.
3. **AI engine is stateless and evidence-driven.** LangGraph workflow (Intent → Context →
   Retrieval → Diagnostic → Environment → Temporal → Planning → Execution → Verification →
   Memory). Deterministic tools do non-reasoning work; the LLM only ranks hypotheses and
   plans. Every investigation stores an evidence trail with observed-fact vs hypothesis
   separation.
4. **Append-only journal + content-addressed snapshots.** Events are immutable rows;
   file snapshots store one blob per content hash, per-file pointers per snapshot, and
   diffs where applicable. Restoration is three-way (base snapshot, current file, target)
   and never silently overwrites uncommitted work. No destructive `git reset` default.
5. **Contracts first.** `packages/protocol/schemas/*.json` (JSON Schema) is the single
   source of truth; TS types (zod) and Python models (pydantic) are generated/verified
   from it by a drift-check script.

## 4. Repository structure

```
DevChronos/
├─ AGENTS.md  README.md  ARCHITECTURE.md  TASKS.md
├─ package.json  pnpm-workspace.yaml  pnpm-lock.yaml  tsconfig.base.json
├─ pyproject.toml            # uv workspace: services/local-bridge, packages/cli
├─ .github/workflows/ci.yml
├─ apps/
│  ├─ web/                   # Next.js 16 App Router + /api/v1 route handlers
│  └─ desktop/               # Tauri (milestone 6+)
├─ extensions/
│  ├─ vscode/                # esbuild, stable VS Code APIs
│  └─ chrome/                # Manifest V3, side panel, minimal permissions
├─ services/
│  ├─ ai-engine/             # FastAPI + LangGraph (own pyproject/uv.lock)
│  └─ local-bridge/          # loopback WS+HTTP agent (uv workspace member)
├─ packages/
│  ├─ cli/                   # Typer CLI (uv workspace member)
│  ├─ protocol/              # JSON Schema contracts + generated ts/py + drift check
│  ├─ ui/                    # shared React components (shadcn-based)
│  └─ config/                # eslint, tsconfig, env schema
├─ infrastructure/           # docker-compose (postgres, qdrant), deploy docs
├─ evaluations/              # failure scenarios, metrics, baselines
├─ tests/                    # integration + Playwright e2e
└─ docs/                     # ARCHITECTURE companions (this file's details)
```

## 5. Dependency decisions (versions verified against npm/PyPI, 2026-12-13)

### TypeScript / frontend
| Package | Pin | Why |
|---|---|---|
| next | 16.5.1 | current stable App Router |
| next-auth | 5.0.0-beta.32 | Auth.js v5 is required by spec; v4 does not support App Router properly |
| @auth/prisma-adapter | 2.11.3 | pairs with Auth.js v5 |
| prisma / @prisma/client | 7.10.1 | `prisma@latest` is `8.0.0-rc.43` (RC) — pin stable major |
| typescript | 5.9.3 | broad tooling compatibility; TS 7 (native) not yet adopted — see UNCERTAINTIES |
| tailwindcss | 4.3.5 | v4 CSS-first config |
| @tanstack/react-query | 5.108.7 | control-plane data layer |
| zustand | 5.1.0 | small shared live-state store only |
| framer-motion | 15.0.2 | restrained motion only |
| zod | 4.6.7 | validation + contract source |
| vitest / playwright | 5.1.2 / 1.66.0 | unit / e2e |
| @qdrant/js-client-rest | 1.20.0 | direct Qdrant access only where needed |
| pino | 10.4.0 | structured logging (web/API) |
| esbuild | 0.28.2 | extension bundling |

### Python
| Package | Pin | Why |
|---|---|---|
| fastapi | 0.168.0 | ai-engine HTTP + SSE |
| pydantic | 2.14.4 | contracts, settings |
| langgraph | 1.3.3 (+ langchain-core 1.9.4) | stateful diagnostic workflow |
| openai | 3.68.0 | OpenAI-compatible client used for **any** base_url (Ollama/OpenRouter/vLLM) |
| sentence-transformers | 6.3.0 | local embeddings (model pinned in config) |
| qdrant-client | 1.20.1 | vector store |
| typer | 0.29.3 | CLI |
| structlog | 26.1.0 | structured logging |
| psutil | 7.2.2 | cross-platform process/port inspection |
| uvicorn | 0.56.0 | ASGI server |
| tree-sitter | 0.27.0 (+ language grammars) | code-aware chunking |
| pytest / httpx | 9.2.0 / 0.29.0 | tests |
| argon2-cffi | 25.1.0 | password hashing (Auth.js credentials provider) |

**Rules:** lockfiles committed (`pnpm-lock.yaml`, `uv.lock`); pin exact versions in
lockfiles; upgrade only with a `docs/DECISIONS.md` entry + passing CI.

## 6. Quality gates

- `pnpm typecheck` (strict), `pnpm lint`, `pnpm test`, `pnpm build` (web)
- `uv run pytest` for bridge/cli; `uv run pytest` in `services/ai-engine`
- `pnpm protocol:check` — schema ↔ TS ↔ Python drift check
- Playwright e2e for the DoD workflow (milestone gate, not per-commit until M2)
- CI: GitHub Actions matrix on Windows + Linux (macOS best-effort)
