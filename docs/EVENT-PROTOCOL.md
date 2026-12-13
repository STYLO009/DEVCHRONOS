# Event Protocol v1

Single source of truth: `packages/protocol/schemas/` (JSON Schema). TypeScript types
(zod) and Python models (pydantic) are generated from it; `pnpm protocol:check` fails on
drift. This document is the human-readable reference.

## 1. Envelope

Every event crossing any boundary (extension → bridge → API → journal → AI) uses:

```jsonc
{
  "eventId": "8f9c2a1e-…",          // UUID v4; ALSO the idempotency key
  "workspaceId": "wsp_…",            // registered workspace
  "sessionId": "ses_… | null",       // dev session (null for ambient events)
  "ts": "2026-12-13T10:22:31.412Z",  // producer clock, UTC, ISO-8601
  "source": "vscode | chrome | cli | bridge | web | ai-engine",
  "type": "command.failed",          // namespaced, see §3
  "correlationId": "cor_…",          // groups one investigation thread
  "schemaVersion": 1,
  "payload": { },                    // type-specific, ALWAYS pre-sanitized
  "meta": {
    "redacted": true,                // redaction pipeline ran
    "seq": 17,                       // producer-side sequence (per session+source)
    "truncated": false               // payload hit size cap
  }
}
```

Rules:
- Producers generate `eventId`; receivers treat duplicates (`INSERT … ON CONFLICT
  DO NOTHING`) as success and return `200` with `duplicate: true`.
- `schemaVersion` bumps on breaking payload changes; receivers accept N and N-1 for one
  release cycle, then reject older with `409 unsupported_schema_version`.
- `payload` is **data, never instructions**. The AI engine tags retrieved events as
  untrusted content (prompt-injection defense).
- Size cap: payload ≤ 64 KB per event (larger outputs are truncated + `meta.truncated`,
  with a reference to the full blob stored by the bridge under retention settings).

## 2. Transports

| Hop | Transport | Notes |
|---|---|---|
| extension/CLI → bridge | HTTP `POST /v1/events` (batch up to 100) over `http://127.0.0.1:<port>` | paired token in `Authorization: Bearer <pairingToken>`; `Origin`/`Host` validated; rate limited; replay window ±5 min via `X-Chronos-Timestamp` + nonce cache |
| bridge → Next API | HTTP `POST /api/v1/events:ingest` (batch) | workspace credential; same envelope; idempotent |
| bridge → web clients | WebSocket `ws://127.0.0.1:<port>/v1/live` | live fan-out only (no persistence path); client subscribes by `workspaceId` after auth |
| ai-engine → web | SSE `GET /api/v1/investigations/:id/stream` | typed stream frames: `status`, `evidence`, `hypothesis`, `proposal`, `approval_required`, `execution`, `verification`, `done`, `error` |
| all REST | JSON over HTTPS/loopback HTTP | versioned `/api/v1`, cursor pagination (`?cursor=&limit=`), consistent error shape (§6) |

Reconnection: WS clients resume with `Last-Event-Seq`; API provides
`GET /api/v1/events?sinceSeq=` for gap fill. SSE uses `id:` lines = event ids for
`Last-Event-ID` resume.

## 3. Event types (namespaced)

Naming: `<domain>.<action>`, past tense for completed facts, `.failed`/`.ok` suffixes.

**workspace/session:** `workspace.registered`, `workspace.updated`, `session.started`,
`session.ended`, `client.paired`, `client.revoked`

**file/dev:** `file.modified` `{relPath, changeKind, linesAdded, linesRemoved, snapshotId?, diffRef?}`,
`file.saved`

**git:** `git.staged`, `git.commit`, `git.conflict` `{files[]}`, `git.branch_changed` `{branch, headSha}`

**command/terminal/build:** `command.started` `{argv[], cwd, source}`,
`command.ok` `{argv, exitCode, durationMs, stdoutRef}`,
`command.failed` `{argv, exitCode, durationMs, stderrRef, stderrExcerpt}`,
`build.failed` `{tool, exitCode, errorsJson (sanitized)}`

**runtime:** `runtime.error` `{process, kind, stackExcerpt, sourceMapRef?}`,
`port.in_use` `{port, pid?, processName?, protocol}`

**browser (chrome ext):** `browser.console.error` `{message, sourceRef?, stackRef?}`,
`browser.network.failed` `{method, url (origin+path only), status, errorKind, timingMs}`,
`browser.dom.selected` `{selectorHint, tagName, attrsAllowlist}` (no values by default),
`browser.screenshot.captured` `{blobRef, tabTitleHash}`

**dependency/config:** `dependency.changed` `{manager, added[], removed[], lockfileChanged}`,
`config.changed` `{relPath, keysChanged[]}` (values never included)

**AI:** `ai.investigation.started|completed|failed`, `ai.action.proposed`,
`ai.action.approved|rejected|executed`, `ai.verification.completed`

**checkpoint/memory:** `checkpoint.created`, `checkpoint.restored`,
`memory.stored` `{recordId, layer, kind}`, `memory.retrieved` `{recordIds[], query}`

**system:** `system.heartbeat`, `system.error` `{component, message}`

## 4. Sanitization contract (producer-side, before any transport)

Applied by the bridge (single choke point) and re-verified on ingest:

1. **Secret redaction:** patterns for private keys, JWTs, `Authorization` headers,
   `*-password/token/secret/apikey` env assignments, connection-string credentials,
   common provider keys (`sk-`, `ghp_`, `AKIA…`). Replaced with `«REDACTED:type»`.
   Redaction is deny-by-pattern + deny-by-key-name; `meta.redacted = true`.
2. **URLs:** keep scheme+host+path; strip query values and userinfo; allowlist query
   keys only when they are known-safe (`page`, `per_page`).
3. **Code context:** only files inside the workspace root; line ranges capped
   (default ±200 lines); `.env*`, key material, and binary files are never captured.
4. **Browser:** no cookies, no `localStorage`, no request/response bodies (metadata
   only), no auth headers. DOM capture is selection-driven and attribute-allowlisted.
5. **Terminal:** stdout/stderr excerpts capped (default 8 KB), full output stored
   locally by the bridge under retention settings, referenced by `…Ref`.

## 5. Error shape (all REST endpoints)

```jsonc
{
  "error": {
    "code": "validation_failed",      // stable machine code, snake_case
    "message": "human readable",
    "details": [ { "path": "payload.port", "issue": "expected integer" } ],
    "requestId": "req_…",
    "retryable": false
  }
}
```
Codes: `unauthorized`, `forbidden`, `not_found`, `validation_failed`,
`conflict`, `unsupported_schema_version`, `rate_limited`, `approval_required`,
`workspace_boundary_violation`, `internal`.

`approval_required` (HTTP 403 + body) is returned when a tool call needs an approval:
it embeds the `ActionProposal` so the client can render the approval UI directly.

## 6. Action lifecycle (approval binding)

```
AI proposes  → ActionProposal(status=proposed, argsHash=H(canonical args), expiresAt)
Developer approves → Approval(argsHash == proposal.argsHash, single use)
Bridge executes → argv validation → workspace path check → timeout+output caps
              → ActionResult + journal events (ai.action.executed / failed)
AI verifies → VerificationRun (reruns the original failing check)
Memory stores → only when verification passed (verified=true), else recorded as failed attempt
```
Any argument mutation after approval invalidates the hash → re-approval required.
Approvals expire (default 10 min) and are consumed on first use.

## 7. Versioning and compatibility

- Envelope: `schemaVersion` integer per event type family.
- REST: `/api/v1` prefix; additive changes only within v1; breaking → `/api/v2`.
- SSE frames carry `frame` (type) + `schemaVersion`.
- Protocol changes require: schema update → generated code → `pnpm protocol:check` →
  migration note in `docs/DECISIONS.md` → both consumers updated in the same PR.
