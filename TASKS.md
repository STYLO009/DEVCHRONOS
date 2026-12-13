# TASKS.md — Session Log and Status

Single source of truth for progress. Every session appends/updates this file.
Rule: a task is "done" only with recorded real check output (paste command + result).

---

## Current status

- **Phase:** implementation — Milestone 1 (Foundation) code complete, gate green locally.
- **Current milestone:** M1 — Foundation. All AT-1.x verified except **AT-1.1**, whose
  CI workflow is authored but has never executed (no git remote yet).
- **Next actionable task:** (a) create a git remote and push so CI actually runs
  (AT-1.1), (b) then close the M1 gate and move to M2 per `docs/MILESTONES.md`.

---

## Session log

### Session 1 — 2026-12-13 — Environment inspection + planning

**Environment verified (real output):**
- Node `v24.18.0`, npm `11.16.0`, corepack `0.35.0`, Git `2.55.0.windows.3`
- `pnpm` not installed globally → will use corepack with `packageManager` pin
- `uv 0.11.32`, Python `3.14.6` (`py` launcher; 3.12/3.13 also present)
- Docker CLI `29.8.0` — **daemon NOT running** (`docker info` fails: pipe not found)
- Ollama `0.40.22` running: `qwen2.5:3b` (tools), `qwen2.5-coder` (7.6B, completion/insert)
- VS Code `1.150.0`
- Workspace `C:\DEVCHRONOS` was **empty** (fresh repo, not a git repo yet)

**Version checks (live npm/PyPI queries):** recorded in `ARCHITECTURE.md` §5 and
`docs/DECISIONS.md` (ADR-0003/0004/0005). Notable: `prisma@latest` is `8.0.0-rc.43`
→ pin 7.10.1; `next-auth@latest` is 4.x → pin `5.0.0-beta.32`; TypeScript `latest` is
7.0.2 → pin 5.9.3.

**Deliverables produced (planning phase, per spec §17):**
- [x] Architecture and system boundaries → `ARCHITECTURE.md`
- [x] Repository structure → `ARCHITECTURE.md` §4
- [x] Data model → `docs/DATA-MODEL.md`
- [x] Event protocol → `docs/EVENT-PROTOCOL.md`
- [x] Threat model → `docs/THREAT-MODEL.md`
- [x] Dependency decisions → `ARCHITECTURE.md` §5 + `docs/DECISIONS.md`
- [x] Implementation milestones → `docs/MILESTONES.md`
- [x] Acceptance tests → `docs/MILESTONES.md` (AT-1.x … AT-6.x, AT-D1…D12)
- [x] Technical uncertainties → `docs/UNCERTAINTIES.md` (U-1 … U-11)
- [x] Persistent project instructions → `AGENTS.md`
- [x] README + this file

**Checks run this session:** none yet (no code exists). This is expected and recorded
honestly — no tests pass because nothing is implemented.

**Open issues blocking M1 start:**
1. **U-1 (blocker):** PostgreSQL + Qdrant provisioning needs Docker Desktop started,
   or an agreed alternative. User decision required.
2. U-2: decide local-vs-external LLM/embedding strategy for M3 evals (can defer to M3).
3. Repository is not yet a git repo; first implementation session should `git init`
   and make the initial commit.

**Next session:** (a) get planning approval, (b) resolve U-1, (c) `git init` +
monorepo scaffold (pnpm workspace, uv workspace, protocol package, CI) → start AT-1.1.

---

### Session 2 — 2026-12-13 — Milestone 1 implementation (web + bridge + protocol + CI)

**U-1 resolved (user-approved):** Docker Desktop installed and running. Compose brings
up `devchronos-postgres` (`127.0.0.1:5435`) and `devchronos-qdrant`
(`127.0.0.1:6336/6337`), both `healthy` — ports offset from machine-local conflicts
(**ADR-0014**). Verified live: `pg_isready` → `accepting connections`;
`GET http://127.0.0.1:6336/healthz` → `healthz check passed`; collections REST OK.

**Baseline commit:** `661d7da` on `main` (planning docs + scaffold + protocol + web +
infrastructure). This session's remaining work is committed after the gate below.

**Delivered this session:**
- [x] Monorepo scaffold: pnpm workspaces, uv workspace (root `pyproject.toml`),
  `packages/protocol` (zod → JSON Schema → pydantic codegen + `protocol:check` drift gate),
  shared config, Docker Compose.
- [x] Web control-plane API (Next.js 16 route handlers, `/api/v1`): auth (Auth.js v5,
  scrypt password hashing), register, workspaces (+ path-escape validation), pairing
  codes, pairing exchange (single-use, hashed token at rest), client revoke, event
  ingest (UUID idempotency), event read, health. Secret redaction at ingest, rate
  limiting, audit log, append-only event journal (BEFORE trigger + GUC-gated purge,
  **ADR-0013**).
- [x] Local bridge (`services/local-bridge`, uv): config/token store, redaction,
  schemas, bounded buffer, API client, loopback-only HTTP server, host inspection
  (ports/processes/git), Typer CLI (`pair` / `serve` / `status` / `inspect`).
- [x] CI (**AT-1.1**): `.github/workflows/ci.yml` — ubuntu job (postgres:17 service),
  windows job (runner's preinstalled PG 17, service enabled at runtime), python matrix
  (uv). Runs typecheck/lint/test/build, protocol drift gate, pytest, ruff.
- [x] Docs: **ADR-0012** (Prisma 7 config/driver adapter), **ADR-0013** (append-only
  trigger + purge GUC), **ADR-0014** (compose ports); U-1 → resolved.

**Real check output (final gate, this session):**

```
pnpm lint            → LINT: 0
pnpm typecheck       → TYPECHECK: 0   (Prisma client generated, apps/web Done)
pnpm test            → Test Files 4 passed (4), Tests 42 passed (42)   TEST: 0
pnpm build           → BUILD: 0       (Next.js 16.5.1, routes emitted)
pnpm protocol:check  → PROTOCOL-CHECK: 0
uv run pytest -q     → 58 passed, 1 warning in 8.04s   PYTEST: 0
uv run ruff check .  → All checks passed!              RUFF: 0
```

- Protocol TS tests: **13/13 passed** (includes AT-1.9 negative drift test: mutated
  `src/envelope.ts` → `pnpm check` failed as required → source restored → codegen
  positive controls pass).
- Python protocol tests: **6/6** (included in the 58).

**Real E2E runs (no mocks):**

1. `node apps/web/e2e-smoke.mjs` → **14/14 checks passed** over live HTTP
   (register → login → workspace → duplicate 409 → pairing code → exchange →
   replay 409 → ingest → idempotent replay → 401 without token → redaction at rest →
   revoke → 401 → foreign workspace 403).
2. `node apps/web/e2e-pair-bridge.mjs` → **11/11 checks passed**, full stack:
   real API issues pairing code → real bridge CLI `pair` exchanges it → bridge serves
   loopback-only (`/v1/health` 200 on 127.0.0.1) → event ingested through bridge →
   journal row contains `REDACTED`, not the `sk-` secret (AT-1.3/AT-1.6 both sides) →
   missing local token 401 → exact-timestamp replay 409 (AT-1.8 sync path).
   Bridge `status` output never prints the stored client token.
3. Bridge unit/smoke: **52 pytest passed**; `ruff check services/local-bridge` clean;
   AT-1.4 loopback test real: connection to the machine's LAN IP **refused**,
   `127.0.0.1` accepted; `inspect ports/versions/git` cross-checked against real
   host output.

**M1 acceptance coverage (honest):**

| AT | Status | Evidence |
|----|--------|----------|
| AT-1.1 | **authored, not executed** | `ci.yml` exists; runs typecheck/lint/test/build + protocol gate + pytest + ruff. **No git remote → CI has never run.** Locally verified on Windows only. |
| AT-1.2 | ✅ | e2e-smoke: register/login/workspace + invalid/escaping path rejected |
| AT-1.3 | ✅ | e2e-pair-bridge: one-time code pairing, token hashed at rest, never printed; revoke → 401 |
| AT-1.4 | ✅ | bridge test: non-loopback interface refused, 127.0.0.1 accepted |
| AT-1.5 | ✅ | e2e-smoke: duplicate eventId → idempotent, no new rows |
| AT-1.6 | ✅ | unit pattern/key-name tests + both E2Es (JWT/`sk-`/`.env`/conn-string redacted at rest) |
| AT-1.7 | ✅ | bridge `inspect` real ports/processes/git vs ground truth |
| AT-1.8 | ✅ | 52 bridge tests incl. 1000-event offline buffer + sync; E2E covers replay 409 sync path |
| AT-1.9 | ✅ | protocol negative test: drift makes `pnpm check` fail |
| AT-1.10 | ✅ | audit rows asserted for pairing, revocation, workspace changes |

**Gate:** M1 is green **except AT-1.1**, which cannot be honestly claimed until the
workflow runs on a pushed remote. No simulated components in any path above.

**Known issues / notes:**
- `docker compose up` must run from the repo root with
  `--env-file .env -f infrastructure/docker-compose.yml` (running inside
  `infrastructure/` without `.env` fails interpolation) — documented in README.
- A server restart killed Docker Desktop + the dev server mid-session; both were
  restored (containers auto-restarted healthy; `pnpm start` restarted for E2E).

**Next session:** create remote + push → confirm CI green (AT-1.1) → close M1 gate →
start M2 (first vertical integration slice).

---

## Milestone checklist (from docs/MILESTONES.md)

- [ ] M1 Foundation — AT-1.1 … AT-1.10 — **AT-1.2 … AT-1.10 green; AT-1.1 pending first CI run (no remote)**
- [ ] M2 Functional integration — AT-2.1 … AT-2.8
- [ ] M3 Debugging intelligence — AT-D1 … AT-D12, AT-3.1 … AT-3.4
- [ ] M4 DevTime — AT-4.1 … AT-4.8
- [ ] M5 Continuous intelligence — AT-5.1 … AT-5.6
- [ ] M6 Production hardening — AT-6.1 … AT-6.6

## Test results

**Session 2 — 2026-12-13 (final gate, all real runs):**

```
pnpm lint            → exit 0
pnpm typecheck       → exit 0
pnpm test            → 4 files, 42 passed (apps/web vitest)
pnpm build           → exit 0 (Next.js 16.5.1)
pnpm protocol:check  → exit 0 (zod → JSON Schema/pydantic drift gate)
uv run pytest -q     → 58 passed, 1 warning in 8.04s  (52 bridge + 6 protocol)
uv run ruff check .  → All checks passed!
protocol TS tests    → 13/13 (incl. AT-1.9 negative drift test)
e2e-smoke.mjs        → 14/14 checks (live HTTP, no mocks)
e2e-pair-bridge.mjs  → 11/11 checks (API + real bridge CLI + loopback server + journal)
```

**Session 1:** none (planning only — no code existed).

## Architectural decisions this session

- **ADR-0012** Prisma 7: `prisma7.config.ts` + `dotenv/config`, `prisma-client`
  generator → `src/generated/prisma`, `@prisma/adapter-pg` driver adapter.
- **ADR-0013** Append-only journal via BEFORE trigger; purge only with session GUC
  `devchronos.allow_purge=on`; trigger must `RETURN OLD` (returning NULL silently
  cancels the delete — fixed in migration `20261213060000_event_guard_purge_fix`).
- **ADR-0014** Compose ports: Postgres 5435, Qdrant 6336/6337, bridge 7749 —
  machine-local conflicts; U-1 resolved in `docs/UNCERTAINTIES.md`.
- Planning phase adopted ADR-0001 … ADR-0011 in `docs/DECISIONS.md`.
