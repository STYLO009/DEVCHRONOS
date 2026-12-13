# Data Model

PostgreSQL (Prisma 7.10) for structured data; Qdrant for vectors. Draft schema for
Milestone 1 — will be encoded as `apps/web/prisma/schema.prisma` during implementation.

Conventions: UUID primary keys (`uuid()`), `createdAt`/`updatedAt` on mutable tables,
UTC timestamps, soft delete only where explicitly noted. The event journal and snapshot
blobs are **append-only** (no UPDATE/DELETE except retention jobs).

## 1. Identity and access (Auth.js)

- **User** — id, email (unique), name, image, passwordHash? (credentials provider),
  createdAt, lastLoginAt.
- **Session / Account / VerificationToken** — standard Auth.js tables (Prisma adapter).

## 2. Workspace and clients

- **Workspace**
  - id, name, rootPath (normalized absolute path), rootPathHash (case-folded, for
    lookups on Windows), platform, status (`active|archived`)
  - settings Json — retention (event/snapshot days, max bytes), redaction profile,
    allowed providers, feature flags
  - createdAt, archivedAt?
- **PairedClient** — id, workspaceId, kind (`vscode|chrome|cli|bridge|web|desktop`),
  displayName, clientId (public), tokenHash (argon2 of pairing token), scopes Json
  (`events:write`, `context:read`, `actions:execute`, `checkpoints:write`, …),
  createdAt, lastSeenAt?, revokedAt?
- **AuditLog** — id, workspaceId?, actor (userId | clientId), action, target,
  argsHash, result, ip?, ts. Immutable; every approval, execution, export, deletion
  writes here.

## 3. Sessions and the event journal (DevTime core)

- **DevSession** — id, workspaceId, origin (`cli|vscode|web|chrome`), title,
  startedAt, endedAt?, active bool, metadata Json (branch, head commit at start).
- **Event** (append-only)
  - id (UUID = idempotency key), workspaceId, sessionId?
  - ts (event time), receivedAt, seq (bigserial → global ordering per DB)
  - source, type (namespaced, see EVENT-PROTOCOL.md), correlationId, schemaVersion
  - payload Json (**pre-sanitized by the bridge**), payloadHash
  - originClient? (PairedClient id), redacted bool
  - UNIQUE(id); index (workspaceId, ts), (sessionId, seq), (type), GIN on payload
    for keyword search (hybrid retrieval term side)
- **EventReceipt** (optional fast path) — dedupe counters per batch; not required if
  `ON CONFLICT DO NOTHING` on Event.id is used (decision: rely on Event.id conflict).

## 4. Snapshots and checkpoints

- **Snapshot** — id, workspaceId, contentHash (sha256 of manifest), fileCount,
  totalBytes, storagePath (relative to workspace snapshot root), createdAt,
  trigger (`manual|pre-action|auto`), createdBy (userId|clientId|system).
- **SnapshotFile** — id, snapshotId, relPath (POSIX-normalized, workspace-relative),
  contentHash, sizeBytes, mode, changeKind (`added|modified|deleted` vs parent).
  One row per file; blob stored once per contentHash (**content-addressed store**,
  `snapshots/objects/ab/abcdef…`).
- **Checkpoint** — id, workspaceId, sessionId?, snapshotId, label, reason,
  gitCommitSha?, knownGood bool, verifiedAt?, verificationSummary Json,
  parentCheckpointId?, createdAt.
- **CheckpointVerification** — id, checkpointId, method (`test|command|build|manual`),
  command?, status (`passed|failed|unknown`), exitCode?, evidenceRef (Event id),
  ranAt.

Restoration computes a three-way merge: base = SnapshotFile of the checkpoint's parent
(or the file's state at checkpoint), theirs = checkpoint content, mine = current working
file. Conflicts are surfaced to the developer; nothing is overwritten silently.

## 5. Investigations and actions (AI)

- **Investigation** — id, workspaceId, sessionId?, status
  (`queued|running|awaiting_approval|executing|verifying|resolved|unresolved|failed`),
  intent (router output), problemSummary, observedEvidence Json (facts only),
  hypotheses Json (ranked, each with supporting evidence ids), missingInformation Json,
  proposal Json (files/commands/risks/rollback), outcome Json,
  correlationId (links originating Event), workflowVersion, modelConfig Json
  (provider, model, promptVersion, retrievalParams), tokensIn/Out, costUsd?,
  startedAt, finishedAt?
- **EvidenceItem** — id, investigationId, kind (`file|symbol|terminal|browser|log|env|
  git|memory|doc`), ref (path/line/event id), excerpt (sanitized), observedAt,
  sourceEventId?, trusted (`observed|derived`).
- **ActionProposal** — id, investigationId, seq, kind (`read|workspace_write|
  process|dependency|network|destructive`), title, argv/args Json (canonical),
  cwd, expectedEffect, risk (`low|medium|high`), rollback Json?,
  status (`proposed|approved|rejected|expired|executing|executed|failed`),
  argsHash (sha256 of canonical args), expiresAt?, createdAt.
- **Approval** — id, actionProposalId, grantedBy (userId), argsHash (must equal
  proposal.argsHash), scope Json (exact arguments approved), grantedAt, usedAt?,
  revokedAt?. Single-use; any arg change invalidates it.
- **ActionResult** — id, actionProposalId, status, exitCode?, startedAt, finishedAt,
  stdoutRef/errRef (Event ids), outputBytes, truncated bool, snapshotAfterId?.
- **VerificationRun** — id, investigationId, actionProposalId?, method, command?,
  status (`passed|failed|inconclusive`), exitCode?, evidenceRef, ranAt, notes.

## 6. Memory (four layers)

- **MemoryRecord**
  - id, workspaceId, layer (`working|episodic|semantic|procedural`), kind
    (`error_pattern|fix|session_summary|architecture|preference|decision|runbook|symbol`)
  - title, body (markdown), fingerprint? (normalized error fingerprint, e.g.
    `EADDRINUSE|node|tcp-listen`), tags Json, metadata Json (branch, commit,
    path, language, dependencyVersions, ts range)
  - sourceInvestigationId?, sourceSessionId?, verified bool, verificationRef?
  - createdAt, updatedAt, lastAccessedAt?, embeddingModel?, qdrantPointId?,
    deletedAt? (retention/export before purge)
  - Index (workspaceId, layer, fingerprint), (workspaceId, verified)
- **Working memory** is scoped to the live DevSession: recent Events (last N per
  source) + selected source files — materialized from the journal, not duplicated.

Qdrant collections (payload-filtered by `workspaceId` **and** `userId` on every query):

| Collection | Vector | Payload |
|---|---|---|
| `devchronos_memory` | memory body embedding | workspaceId, userId, layer, kind, fingerprint, verified, branch, commit, ts, tags |
| `devchronos_code` | code-chunk embedding (tree-sitter chunked) | workspaceId, userId, path, language, symbols[], branch, commit, ts, dependencyVersions |

## 7. Git and integrations

- **GitCommit** — id, workspaceId, sha, shortSha, message, authorName/Email,
  authoredAt, parents Json, files Json (paths + status), linkedInvestigationId?,
  linkedCheckpointId?. Populated on-demand by bridge inspection (no full repo mirror).
- **Integration** — id, workspaceId, kind (`github|vscode|chrome|ollama|openrouter|…`),
  status (`connected|degraded|disconnected|unconfigured`), config Json (non-secret),
  secretRef? (Key Vault–style local encrypted ref — never plaintext), health Json,
  lastHeartbeatAt, createdAt.
- **GitHubLink** — id, workspaceId, installationId, repoOwner, repoName,
  permissions Json, installedAt, suspendedAt?.
- **ExportJob / DeletionJob** — id, workspaceId, kind (`export|purge`), scope Json
  (date range, layers, event types), status, requestedBy, requestedAt, completedAt?,
  artifactPath?.

## 8. Retention

Workspace.settings drives scheduled jobs (bridge-side or API-side cron):
delete Events older than N days (default: none — retention is opt-in), drop unreferenced
snapshot blobs, soft-delete then purge MemoryRecords. Every purge writes AuditLog and
honors export-first (warning in UI).

## 9. Entity relationship (summary)

```
User ─┬─ Session (Auth.js) ─── Account
      └─ Workspace ─┬─ PairedClient
                    ├─ DevSession ── Event* (append-only journal)
                    ├─ Snapshot ── SnapshotFile* ──(contentHash)──► object store
                    │     └─ Checkpoint ── CheckpointVerification*
                    ├─ Investigation ─┬─ EvidenceItem*
                    │                 ├─ ActionProposal ── Approval? ── ActionResult?
                    │                 └─ VerificationRun*
                    ├─ MemoryRecord*  (── qdrantPointId ──► Qdrant)
                    ├─ GitCommit*
                    ├─ Integration* / GitHubLink*
                    └─ AuditLog*  ExportJob*  DeletionJob*
```
