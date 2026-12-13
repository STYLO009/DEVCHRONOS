# TASKS.md — Session Log and Status

Single source of truth for progress. Every session appends/updates this file.
Rule: a task is "done" only with recorded real check output (paste command + result).

---

## Current status

- **Phase:** planning complete — awaiting planning approval (see §"Planning deliverables").
- **Current milestone:** M1 — Foundation (not started).
- **Next actionable task:** resolve `U-1` (data-store provisioning), then scaffold the
  monorepo per `docs/MILESTONES.md` M1 scope.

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

## Milestone checklist (from docs/MILESTONES.md)

- [ ] M1 Foundation — AT-1.1 … AT-1.10
- [ ] M2 Functional integration — AT-2.1 … AT-2.8
- [ ] M3 Debugging intelligence — AT-D1 … AT-D12, AT-3.1 … AT-3.4
- [ ] M4 DevTime — AT-4.1 … AT-4.8
- [ ] M5 Continuous intelligence — AT-5.1 … AT-5.6
- [ ] M6 Production hardening — AT-6.1 … AT-6.6

## Test results

_(empty — no implementation yet)_

## Architectural decisions this session

_(none new; planning adopted ADR-0001 … ADR-0011 in `docs/DECISIONS.md`)_
