# Threat Model — DevChronos AI

Scope: local-first deployment on a developer machine (Windows 11 primary), with optional
external dependencies (GitHub App, external LLM providers). Method: assets → trust
boundaries → threats (STRIDE) → mitigations → verification. Reviewed at every milestone
gate; update this document when boundaries change.

## 1. Assets

| Asset | Sensitivity | Where it lives |
|---|---|---|
| Source code & diffs | high | workspace files, snapshots (local disk) |
| Credentials (`.env`, tokens, keys) | critical | OS env / files — must **never** leave the machine unredacted |
| OAuth/GitHub App tokens | critical | bridge encrypted store, `Integration.secretRef` |
| Pairing tokens / API credentials | critical | hashed at rest (argon2), transmitted once |
| Event journal & snapshots | high (may contain code excerpts) | PostgreSQL + local object store |
| AI investigations & memory | high (code excerpts, error text) | PostgreSQL + Qdrant |
| Session cookies / browser data | critical | **out of scope — never collected** |
| Model prompts (may embed evidence) | high | ai-engine memory, external provider (opt-in) |

## 2. Trust boundaries

```
B1  Browser/VS Code/CLI process ──► local bridge        (untrusted → semi-trusted)
B2  local bridge ──► OS (files, subprocesses, processes) (privilege boundary)
B3  local bridge / web ──► PostgreSQL, Qdrant            (app → data store)
B4  web/API ──► authenticated developer                 (identity boundary)
B5  ai-engine ──► external LLM provider / GitHub         (data egress boundary)
B6  retrieved content (events, web docs, repo files) ──► LLM prompt (untrusted input)
B7  AI-proposed action ──► bridge execution              (approval boundary)
```

## 3. Threats and mitigations

### B1 — Extension/CLI → bridge

| Threat | STRIDE | Mitigation |
|---|---|---|
| Untrusted local process sends forged events | Spoofing | Pairing handshake: one-time pairing code shown in bridge UI/CLI, exchanged for a client token (argon2-hashed at rest); per-client scopes; loopback bind; token rotation/revoke |
| Drive-by website posting to `127.0.0.1` bridge | Tampering | Strict `Origin`/`Host` allowlist, `Content-Type` enforcement, custom header requirement (`X-Chronos-Client`), reject non-loopback peer addresses |
| Replayed request | Repudiation | `X-Chronos-Timestamp` ±5 min window + nonce cache; idempotent `eventId` |
| Request flooding / DoS | Denial | Token-bucket rate limit per client (default 120 req/min, 10 MB/min), batch size caps, payload ≤64 KB |
| Token theft from disk | Info disclosure | argon2 hashes only; tokens shown once; scoped (`events:write` ≠ `actions:execute`); revoke endpoint |

### B2 — Bridge → OS

| Threat | Mitigation |
|---|---|
| Arbitrary command execution (unrestricted shell) | **No shell strings.** argv arrays only, validated per-command schemas (allowlist of executables per scope), `shell=False`, cwd must be inside workspace root |
| Path traversal / symlink escape | Normalize + resolve real paths; every read/write must resolve inside an authorized workspace root (symlink-aware, Windows junction-aware); reject `..`, absolute paths outside root, and reparse-point escapes |
| Resource exhaustion by subprocess | Timeouts (default 60 s, configurable), output byte caps with truncation flag, cancellation propagation, concurrency limit (default 4) |
| Malicious event payload → command injection | Payloads are data: validated against schema, then passed as structured arguments — never string-interpolated into commands |
| Secrets leaking into events/journal | Deny-by-pattern + deny-by-key-name redaction before any transport; re-verified on ingest; `.env*` and key files never captured |
| Snapshot restore destroys uncommitted work | Three-way comparison, explicit conflict UI, no destructive git reset, checkpoint created before any approved write |

### B3 — Data stores

| Threat | Mitigation |
|---|---|
| SQL/NoSQL injection | Prisma parameterization; Qdrant payload filters built structurally, never from raw strings |
| Cross-workspace / cross-user data leakage | `workspaceId` + `userId` filters on **every** repository and Qdrant query (enforced in a data-access layer, tested); retrieval queries reject if scope missing |
| Qdrant/Postgres reachable from network | Compose binds ports to `127.0.0.1`; credentials via env (never committed); separate credentials per service |
| Journal tampering (repudiation) | Append-only table (no UPDATE/DELETE grants for app role), AuditLog for admin actions, monotonic `seq` for gap detection |

### B4 — Identity (web)

| Threat | Mitigation |
|---|---|
| Credential stuffing / weak passwords | Auth.js credentials provider, argon2id hashing (argon2-cffi), minimum length policy, login rate limiting |
| Session fixation / theft | Auth.js session strategy with secure, `HttpOnly`, `SameSite=Lax` cookies; HTTPS-only in production; session rotation on login |
| CSRF | Auth.js + SameSite cookies; mutating endpoints require session + JSON content type |
| Broken access control | Every workspace-scoped route resolves membership before data access; denied by default; covered by integration tests |

### B5 — Egress (LLM providers, GitHub)

| Threat | Mitigation |
|---|---|
| Sensitive data sent to external provider | Local-first default (Ollama). External providers require explicit opt-in per workspace; field-level allowlist per event type; blanket deny for `.env*`, key material, auth headers, unsanitized terminal output; UI shows exactly what will be sent before first external call |
| Prompt containing secrets via retrieval | Redaction applied at journal ingest (before storage), so retrieval returns already-sanitized content |
| GitHub token over-privilege / exfiltration | GitHub App with minimum scoped permissions, per-repo installation, short-lived installation tokens, writes only after explicit approval, all calls audited |
| Malicious GitHub content (issue text) → prompt injection | Retrieved remote content wrapped as untrusted data with explicit framing; never executed as instructions; approval gate on any write |

### B6 — Prompt injection

| Threat | Mitigation |
|---|---|
| Event/file/doc content instructing the model | Retrieval results and tool outputs are delimited as data; system prompt states they are untrusted; tool selection is constrained to a fixed tool schema |
| Model choosing unsafe tools | Permission engine **outside** the LLM classifies every call; LLM cannot bypass (defense in depth); prohibited-action list enforced deterministically before execution |
| Approval UI spoofing (proposal ≠ executed args) | Approval binds to `argsHash` of canonical args; bridge re-hashes at execution; mismatch → reject |

### B7 — Approval and execution

| Threat | Mitigation |
|---|---|
| Time-of-check/time-of-use change | argsHash re-verified immediately before spawn; workspace file changes since proposal are surfaced in the approval UI |
| Approval replay / reuse | Single-use `Approval`, `usedAt` set atomically, expiry (default 10 min) |
| Destructive action slip-through | Risk classes: destructive/irreversible always requires fresh approval + typed confirmation in UI; never auto-approved by policy |
| Silent partial failure | `ActionResult` records exit code + truncated output; VerificationRun must independently confirm the original failure is gone; otherwise status = `unresolved` |

## 4. Additional controls

- **Audit logging:** every approval, execution, export, deletion, pairing, and token
  revocation → `AuditLog` (actor, action, target, argsHash, result, timestamp).
- **Encrypted credential storage:** provider/GitHub tokens encrypted at rest
  (AES-256-GCM with a machine-local key from OS credential store; key never leaves
  machine; rotation supported). Never stored in Postgres plaintext.
- **Rate limiting & replay:** see B1; applied per client identity.
- **Data subject controls:** retention settings, full export (JSON + artifacts),
  permanent deletion (events, snapshots, memory) with AuditLog trail.
- **Offline operation:** bridge buffers events locally (bounded queue, spill to disk)
  and syncs when connectivity returns; core capture/execute/verify works without cloud.
- **Dependency hygiene:** lockfiles committed, `pnpm audit`/`uv audit` in CI,
  Renovate-style upgrades require DECISIONS entry.

## 5. Verification (per milestone)

- M1: auth/session tests, workspace isolation tests, loopback bind test, redaction unit
  tests, path-boundary tests (traversal + symlink escape on Windows & Linux CI).
- M2: pairing handshake tests, replay/rate-limit tests, extension permission review.
- M3: approval-binding tests (argsHash mismatch, expiry, reuse), prompt-injection
  regression suite (retrieved-content canaries), unsafe-action-rate metric = 0 in evals.
- M4: restore conflict tests (never overwrite uncommitted), journal immutability test.
- M5: egress allowlist tests (no `.env`/secret in outbound payloads), GitHub scope audit.
- M6: external security review, fuzzing of event ingestion, offline-mode chaos test.
