# Architecture Decision Records

Format: short ADRs, one file section each, newest last. Status: `accepted | superseded |
deprecated`. Decision date + decider recorded. Uncertainties live in
`docs/UNCERTAINTIES.md` until resolved here.

---

## ADR-0001 — Two-plane communication (REST/SSE control plane + loopback WS live plane)
- **Date:** 2026-12-13 · **Status:** accepted
- **Context:** real-time events (terminal, file, process) and persistent data
  (investigations, checkpoints) have different consistency and latency needs; Next.js
  route handlers do not offer first-class WebSocket server support.
- **Decision:** Next.js `/api/v1` REST + SSE owns persisted data and investigation
  streaming. The local bridge owns a `127.0.0.1` WebSocket for live fan-out. Bridge
  batches journal writes to the API with idempotent `eventId`.
- **Consequences:** one live channel to secure (pairing token); web UI subscribes to
  two sources (TanStack Query + small Zustand store); no custom Next server needed.

## ADR-0002 — Bridge is the sole OS-facing executor
- **Date:** 2026-12-13 · **Status:** accepted
- **Context:** extensions, CLI, web, and AI engine all could touch the filesystem/OS.
- **Decision:** only `services/local-bridge` reads workspace files, inspects
  processes/ports/git, and executes approved commands. Others request via scoped APIs.
- **Consequences:** single audit + redaction choke point; bridge must be robust and
  offline-capable; slightly more latency for extension file reads.

## ADR-0003 — Prisma pinned to 7.10.1 (not 8.0.0-rc)
- **Date:** 2026-12-13 · **Status:** accepted (see U-10)
- **Decision:** npm `latest` for `prisma` is an RC; pin `prisma` and `@prisma/client`
  to 7.10.1 until Prisma 8 stable.

## ADR-0004 — Provider-independent LLM access via OpenAI-compatible client
- **Date:** 2026-12-13 · **Status:** accepted
- **Context:** Ollama (local default) and OpenRouter-compatible providers must be
  interchangeable.
- **Decision:** one client wrapper (`openai` SDK, configurable `base_url` + model +
  API key) behind a `LlmProvider` interface; provider selection is workspace config,
  not code. Embeddings are separate (sentence-transformers local, pinned model).
- **Consequences:** no vendor lock-in; eval harness can swap providers per run;
  provider-specific features (e.g., reasoning formats) must be feature-detected.

## ADR-0005 — TypeScript pinned to 5.9.3
- **Date:** 2026-12-13 · **Status:** accepted (revisit at M6, see U-4)
- **Decision:** TS 7 native compiler is `latest` but ecosystem (Next, Prisma, ESLint)
  compatibility unverified; pin 5.9.3 for determinism.

## ADR-0006 — Contracts: JSON Schema as single source of truth
- **Date:** 2026-12-13 · **Status:** accepted
- **Decision:** `packages/protocol/schemas/*.json` → generated zod types (TS) and
  pydantic models (Python); `pnpm protocol:check` fails CI on drift. Human reference:
  `docs/EVENT-PROTOCOL.md`.
- **Consequences:** one place to change contracts; generation step must be deterministic
  and pinned.

## ADR-0007 — Separate uv projects: (bridge + CLI) workspace vs ai-engine
- **Date:** 2026-12-13 · **Status:** accepted
- **Decision:** root `pyproject.toml` uv workspace = `services/local-bridge` +
  `packages/cli` (shared lightweight deps). `services/ai-engine` is an independent uv
  project (torch/sentence-transformers must not burden CLI installs).
- **Consequences:** two lockfiles for Python; protocol pydantic models shared via path
  dependency or generated into each project (chosen: generated copy + drift check).

## ADR-0008 — Postgres for relationships, Qdrant for vectors; no graph DB yet
- **Date:** 2026-12-13 · **Status:** accepted
- **Decision:** sessions/investigations/checkpoints/memory links are relational in
  Postgres; semantic search in Qdrant; introduce a graph DB only with a measured need
  (spec §3).
- **Consequences:** hybrid retrieval = SQL filters + Qdrant payload filters + keyword
  (Postgres GIN / simple inverted index) merged in Python.

## ADR-0009 — Snapshot storage: content-addressed objects + per-snapshot manifests
- **Date:** 2026-12-13 · **Status:** accepted
- **Decision:** blob per sha256, `SnapshotFile` rows per snapshot, diffs stored when
  cheaper than full content; avoids duplicating projects (spec §7).
- **Consequences:** GC needed for unreferenced blobs (retention job); restore logic
  reads through the manifest with three-way merge.

## ADR-0010 — Chrome extension interim transport = loopback HTTP with pairing token
- **Date:** 2026-12-13 · **Status:** accepted (native messaging targeted in M6, U-9)
- **Decision:** MV3 side panel posts sanitized events to bridge loopback endpoint with
  pairing token + Origin checks; native messaging becomes the production transport at
  M6 hardening.
- **Consequences:** residual drive-by risk mitigated by header/Origin/rate checks
  (THREAT-MODEL B1); packaging later must add native host manifests.

## ADR-0011 — Event journal is append-only in PostgreSQL with UUID idempotency keys
- **Date:** 2026-12-13 · **Status:** accepted
- **Decision:** `Event.id` UUIDv4 = idempotency key; `ON CONFLICT DO NOTHING`;
  monotonic `seq` for gap detection/replay; no UPDATE/DELETE for the app role.
- **Consequences:** ordering is per-session+seq (not global wall-clock); retention uses
  partitioned purge jobs with AuditLog.

## ADR-0012 — Prisma 7 uses the new config format, driver adapters, and explicit client output
- **Date:** 2026-12-13 · **Status:** accepted
- **Decision:** Prisma 7.10.1 setup: `prisma7.config.ts` (CLI no longer loads `.env`
  itself → explicit `import "dotenv/config"`), `prisma-client` generator with
  `output = "../src/generated/prisma"` (gitignored, regenerated by `prisma generate`),
  runtime via `@prisma/adapter-pg` driver adapter (no native query-engine binary).
  Generated client is imported as `@/generated/prisma/client`.
- **Consequences:** `typecheck`/`test` scripts run `prisma generate` first; schema
  changes require re-running generate; CI must set `DATABASE_URL`/`TEST_DATABASE_URL`
  explicitly.

## ADR-0013 — Append-only journal enforced by a DB trigger with explicit purge opt-in
- **Date:** 2026-12-13 · **Status:** accepted
- **Decision:** `BEFORE UPDATE OR DELETE` trigger on `Event` always rejects UPDATE;
  DELETE is rejected unless the session sets `devchronos.allow_purge = on`
  (session-scoped GUC, used only by audited retention purges and test cleanup).
  The purge path must `RETURN OLD` — a BEFORE trigger returning NULL silently cancels
  the row operation (bug found and fixed in migration `20261213060000_event_guard_purge_fix`).
- **Consequences:** every write path stays insert-only even under a compromised app
  connection; tests use a `purgeJournal()` helper wrapping `SET LOCAL` + `DELETE` in
  one transaction.

## ADR-0014 — Data stores via Docker Compose with machine-local port offsets (U-1)
- **Date:** 2026-12-13 · **Status:** accepted (user decision)
- **Decision:** PostgreSQL 17 + Qdrant 1.20.3 run as Docker Compose containers bound
  to loopback (`infrastructure/docker-compose.yml`). Ports are offset from defaults
  because other projects on this machine occupy 5434/6333/6334: Postgres → **5435**,
  Qdrant → **6336/6337**, future bridge → **7749**. Credentials/ports live in the
  gitignored root `.env` (`infrastructure/.env.example` is the committed template).
- **Consequences:** local dev and CI use the same compose file on Linux; the Windows
  CI runner instead uses its preinstalled PostgreSQL 17 (see `.github/workflows/ci.yml`
  header for the verified runner-image facts). Compose must be running before
  integration tests (`docker compose up -d`).

## ADR-0015 — JS toolchain migrated from pnpm to Bun (package manager + script runner)
- **Date:** 2026-12-13 · **Status:** accepted (user decision)
- **Decision:** Bun 1.4.2 replaces pnpm 12.29.0 as package manager and script runner:
  `workspaces` field in the root `package.json` (replaces `pnpm-workspace.yaml`),
  `bun.lock` (replaces `pnpm-lock.yaml`), `packageManager: bun@1.4.2`, scripts use
  `bun run --workspaces --if-present` / `bun run --filter`, CI uses
  `oven-sh/setup-bun@v2` + `bun install --frozen-lockfile`. **Node 24 remains the
  runtime for toolchain binaries** (Next, Prisma CLI, Vitest, tsc): `bun run` executes
  script bins via their `node` shebangs; repo-owned `.mjs` scripts run under the Bun
  runtime directly (`bun script.mjs`), proven by the E2E runs.
- **Consequences:**
  - `trustedDependencies: [esbuild, prisma, @prisma/engines]` mirrors the former
    pnpm `allowBuilds` list — the dependency-hygiene rule in THREAT-MODEL.md is kept.
  - **Lost:** pnpm's `minimumReleaseAge` supply-chain age gate (Bun has no
    equivalent). Mitigations: `bun.lock` pins exact versions with integrity hashes,
    CI installs `--frozen-lockfile`, dependency changes stay review-gated in PRs.
  - **Behavioral difference found and fixed:** Bun auto-loads `.env` into script
    environments (pnpm did not). `apps/web/.env` contained `NODE_ENV=development`,
    which made `next build` refuse to run — the line was removed (Next.js sets
    NODE_ENV itself for dev and build).
  - **Repo-root marker:** the bridge located the repo by finding
    `pnpm-workspace.yaml` (`schemas.py`); after the migration that file no longer
    exists, so the marker is now `bun.lock`. Caught by `uv run pytest` (10 failures)
    and fixed before commit.
  - Verification: the full gate (typecheck/lint/test/build/protocol:check/pytest/ruff)
    and both E2Es were re-run under the Bun toolchain — real output in TASKS.md
    session 3. The AT-1.9 negative test now shells out to `bun run check`.
  - **Runtime probe:** `bun --bun run test` (Bun as the runtime for *everything*) →
    web 42/42 passed, but the AT-1.9 test failed in its restore step: nested
    `bun run gen` aborted with `preload not found ".../tsx/dist/loader.mjs"`
    (Bun + tsx preload resolution in nested invocations). Therefore `--bun` is
    **not** adopted; Node 24 stays the script runtime and Bun is the
    package manager/runner. Probe caused no tree damage (verified: no `driftProbe`
    residue, `schemas/`+`py/` untouched).
