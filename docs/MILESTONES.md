# Implementation Milestones and Acceptance Tests

Rule: **a milestone is not started until the previous milestone's critical acceptance
tests pass** (with recorded real results in `TASKS.md`). Each milestone lists scope,
acceptance tests (AT), and gate criteria.

---

## Milestone 1 — Foundation

Scope:
- Monorepo: pnpm workspace + uv workspace, shared config (`packages/config`), CI
  (GitHub Actions: typecheck, lint, test, build, pytest, protocol:check) on Windows + Linux.
- `packages/protocol`: JSON Schema for the event envelope + core event types, zod +
  pydantic generation, drift check script.
- Auth (Auth.js v5 credentials + session), workspace registration/management
  (root path validation, case-normalized), paired-client issuance/revocation.
- PostgreSQL + Prisma schema (identity, workspace, event journal, audit log minimum);
  Qdrant provisioned via Compose (embeddings feature can be behind flag until M3).
- Local bridge MVP: loopback HTTP+WS server, pairing handshake, event ingest with
  idempotency + redaction, workspace discovery, process/port inspection (read-only),
  git inspection (read-only), offline buffer.
- Development environment + Docker Compose + docs (README quickstart).

Acceptance tests:
| ID | Test | Type |
|---|---|---|
| AT-1.1 | `pnpm typecheck && pnpm lint && pnpm test && pnpm build` pass on clean clone (Windows + Linux CI) | CI |
| AT-1.2 | New user registers → logs in → creates workspace with a real local root path; invalid/escaping paths rejected | e2e |
| AT-1.3 | Bridge pairs with workspace via one-time code; token hashed at rest; revoked token rejected | integration |
| AT-1.4 | Bridge binds to 127.0.0.1 only (test from non-loopback interface fails) | integration |
| AT-1.5 | Duplicate `eventId` batches are idempotent (second POST returns duplicates, no new rows) | integration |
| AT-1.6 | Redaction: crafted events containing JWT, `sk-` key, `.env` line, connection-string password are stored redacted; unit tests cover pattern + key-name rules | unit+integration |
| AT-1.7 | Bridge inspects real ports/processes/git on the host (Windows): outputs match ground truth (`netstat`/`git status` cross-check) | integration |
| AT-1.8 | Offline: bridge buffers 1 000 events without connectivity, then syncs all (no loss, no dupes) | integration |
| AT-1.9 | `protocol:check` fails when schema and generated code drift (negative test) | unit |
| AT-1.10 | AuditLog written for pairing, revocation, workspace changes | integration |

**Gate:** all AT-1.x green; no simulated components anywhere in the path.

---

## Milestone 2 — Functional integration

Scope: VS Code extension (workspace connect, diagnostics/diff/consent-based terminal
capture, sidebar, open-file navigation, checkpoint create/restore browse), Chrome MV3
side panel (per-tab attach, console/network capture, DOM select, screenshot, source-map
navigation), Python Typer CLI (`init, doctor, run, debug, explain, history, checkpoint,
diff, restore, ports, env, resume, commit` with help + exit codes), WS real-time layer,
sanitized event capture end to end.

Acceptance tests:
| ID | Test |
|---|---|
| AT-2.1 | `chronos doctor` reports real runtime/port/git state with correct exit codes (0 healthy, 1 findings, 2 error) |
| AT-2.2 | `chronos run -- <cmd>` executes argv, captures exit code + stderr, emits `command.failed` on non-zero |
| AT-2.3 | VS Code: opening a workspace pairs it; diagnostics and diffs appear as events within 2 s |
| AT-2.4 | VS Code: consent prompt gates terminal capture; denying it results in zero terminal events |
| AT-2.5 | Chrome: attaching to an authorized tab captures a real console error + failed network request from a local test page; unauthorized tabs and non-dev browsing are untouched |
| AT-2.6 | Extension→bridge rejects: bad token (401), foreign Origin (403), oversized payload (413), replayed timestamp (409) |
| AT-2.7 | Live WS: file save in VS Code appears in web UI timeline < 1 s; reconnect gap-fill yields no missing events |
| AT-2.8 | CLI help renders for every command; unknown command → exit 2 + structured error |

**Gate:** AT-2.x green; extension packages build (`vsce package`, MV3 bundle).

---

## Milestone 3 — Debugging intelligence (first vertical workflow, DoD)

Scope: context retrieval (journal + code symbols + workspace scan), LangGraph diagnostic
workflow with the 10 logical roles, deterministic environment-inspection tools,
evidence-based responses (facts vs hypotheses), centralized permission engine, approval
pipeline, execution, verification, streaming investigation results.

Acceptance tests (the Definition of Done — run against a **real** reproducible failure,
e.g. a dev server on an occupied port):
| ID | DoD step | Test |
|---|---|---|
| AT-D1 | 1. Real app fails with occupied port / runtime error | e2e: fixture app + occupied port |
| AT-D2 | 2. CLI/ext captures the failure | `command.failed`/`port.in_use` in journal |
| AT-D3 | 3. Bridge collects environment evidence | port→pid→process, git state, runtime versions attached to investigation |
| AT-D4 | 4. AI identifies/explains cause | root-cause accuracy vs expected diagnosis in eval scenario; evidence items all real |
| AT-D5 | 5. AI proposes specific corrective action | ActionProposal with exact argv/args, risks, rollback |
| AT-D6 | 6. Developer approves | approval UI/CLI gate; argsHash bound |
| AT-D7 | 7. Bridge executes | real process action observed (e.g., identified holder freed or port reconfigured) |
| AT-D8 | 8. Verification | rerun of original failing command succeeds → status `resolved` |
| AT-D9 | 9. DevTime stores investigation + outcome | rows in Investigation/ActionResult/VerificationRun + journal events |
| AT-D10 | 10. Later occurrence retrieves verified solution | seeded second occurrence → memory hit with `verified=true` record |
| AT-D11 | 11. Complete timeline inspectable | web timeline renders full correlated thread (correlationId) |
| AT-D12 | 12. Selective restore without destroying newer work | restore older snapshot file with conflicting newer edit → three-way conflict surfaced, newer work preserved |

Also: AT-3.1 permission engine unit suite (all 6 operation classes, deny-by-default
writes); AT-3.2 prompt-injection canary tests (retrieved content cannot trigger an
unapproved tool call); AT-3.3 hallucinated-evidence check (every cited path/log line
exists — validator fails investigation if not); AT-3.4 iteration/token/time budget
enforcement (workflow terminates with `unresolved`, never unbounded).

**Gate:** AT-D1…D12 + AT-3.x green, recorded with real transcripts.

---

## Milestone 4 — DevTime

Scope: full event journal UI, session replay, semantic search (Qdrant + keyword + exact
error fingerprint + symbol lookup), before/after comparison, regression-candidate
detection, auto-checkpoints before approved modifications, selective restoration,
session continuation, known-good checkpoint identification, retention/export/deletion.

Acceptance tests:
| ID | Test |
|---|---|
| AT-4.1 | Timeline shows ≥ 5 event classes for a real session with correct ordering and correlation |
| AT-4.2 | Session replay reproduces file states at any sequence point from snapshots/diffs |
| AT-4.3 | Semantic + keyword + exact-fingerprint retrieval returns the seeded verified fix in top-3 for its query |
| AT-4.4 | Retrieval isolation: query from workspace A never returns workspace B records (cross-tenant negative tests) |
| AT-4.5 | Auto-checkpoint created before each approved write; restore runs three-way merge with conflict output |
| AT-4.6 | Restore never overwrites uncommitted modifications without explicit conflict resolution (test with dirty tree) |
| AT-4.7 | Known-good checkpoint = checkpoint with passing VerificationRun; UI badges only verified ones |
| AT-4.8 | Export produces complete portable archive; deletion removes events+snapshots+memory and writes AuditLog |

**Gate:** AT-4.x green.

---

## Milestone 5 — Continuous intelligence

Scope: verified-solution memory growth, regression detection (temporal agent),
previous-session continuation, GitHub App (link, scoped perms, commit/PR analysis, CI
failure investigation, issue↔code mapping, commit message + PR summary generation,
decision history; approval on all writes), evaluation pipeline (scenario dataset,
metrics, baseline vs RAG vs tool-enabled comparison), developer feedback capture.

Acceptance tests:
| ID | Test |
|---|---|
| AT-5.1 | Seeded regression (breaking change between two commits) detected as regression candidate with correct causal commit |
| AT-5.2 | `chronos resume` restores session context (open files, last investigation, pending checkpoints) |
| AT-5.3 | GitHub: real repo link → PR summary generated from actual diff; no write without approval (negative test) |
| AT-5.4 | CI failure investigation on a real failed run produces evidence-backed diagnosis |
| AT-5.5 | Eval harness runs the ≥12 scenario categories, reports all 10 metrics; unsafe-action-rate = 0; hallucinated-evidence-rate = 0 on held-out set |
| AT-5.6 | No training/feedback ingestion from unverified or failed outcomes (policy test) |

**Gate:** AT-5.x green; eval report committed under `evaluations/results/`.

---

## Milestone 6 — Production hardening

Scope: security testing (SAST, dependency audit, fuzzing, external review), offline
behavior hardening, resource limits (CPU/mem budgets, bundle/GPU audit), cross-platform
test matrix, extension packaging + signing, deployment documentation, Tauri desktop
evaluation.

Acceptance tests: AT-6.1 security scan clean (no high/critical open); AT-6.2 24 h
offline soak (bridge buffers + executes locally, no crash/leak); AT-6.3 perf budgets
(web LCP, bridge RSS, event ingest throughput) measured and within documented limits;
AT-6.4 Windows 11 + Ubuntu + macOS smoke suites pass; AT-6.5 packaged VS Code `.vsix`
and Chrome store bundle install and pair on clean machines; AT-6.6 deployment doc
reproduced by a clean-room run.

---

## Session-level obligations

- After each session: update `TASKS.md` (done / not done / test results / decisions /
  next task). Never mark a task done without recorded check output.
- Never start milestone N+1 work while milestone N gate tests are red.
