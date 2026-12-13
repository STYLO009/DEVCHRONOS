# Technical Uncertainties (open before implementation)

Identified 2026-12-13 during environment inspection. Each item: impact, current
mitigation, and what would resolve it. **Do not silently close an entry** — move it to
`docs/DECISIONS.md` with rationale when resolved.

## U-1 — Data-store provisioning on this machine (BLOCKER for M1)
- **Fact:** Docker CLI v29.8.0 is installed but the Docker Desktop daemon is **not
  running** (no `docker info`). No local PostgreSQL/Qdrant detected.
- **Impact:** Compose-based Postgres + Qdrant cannot start until the daemon runs (or
  alternatives are chosen). Blocks AT-1.x integration tests.
- **Options:** (a) user starts Docker Desktop → compose up (spec-aligned), (b) install
  native Windows Postgres + Qdrant binaries, (c) dev-only embedded substitutes — rejected
  (would violate "no simulated functionality" for integration tests).
- **Resolution needed:** user decision before M1 implementation begins.

## U-2 — LLM capability for the diagnostic workflow
- **Fact:** Ollama 0.40.22 running with `qwen2.5:3b` (tools-capable, 32K ctx) and
  `qwen2.5-coder` (7.6B, no tools capability listed). Multi-step LangGraph tool-calling
  quality on a 3B model is uncertain; no embedding model installed in Ollama.
- **Impact:** AT-D4/D5 diagnosis quality and eval metrics may be poor locally;
  embeddings need `sentence-transformers` model download (~80 MB, network) or an
  Ollama embedding model pull.
- **Mitigation:** provider-independent client means an OpenRouter-compatible key can be
  added later without code change; deterministic tools carry most of the evidence work
  (LLM ranks hypotheses only). Embeddings default to sentence-transformers
  `all-MiniLM-L6-v2` (CPU, pinned in config).
- **Resolution:** try local qwen2.5-coder for tool calling in M3; if eval root-cause
  accuracy < threshold, request external provider key from user.

## U-3 — Auth.js v5 is beta (`5.0.0-beta.32`)
- **Fact:** `next-auth@latest` is 4.24.15 (no App Router support); v5 remains beta on npm.
- **Impact:** potential API drift, fewer examples; spec mandates Auth.js.
- **Mitigation:** pin exact beta version, wrap auth in `packages/config`-level helpers,
  cover with e2e auth tests (AT-1.2). Re-evaluate at M6.

## U-4 — TypeScript version (5.9.3 vs 7.0.2)
- **Fact:** TS 7 (native Go compiler) is `latest` on npm; ecosystem tooling
  (Prisma, ESLint plugins, Next) compatibility not verified.
- **Mitigation:** pin TS 5.9.3 now (strict mode). Revisit with a compatibility spike at
  M6. Recorded as ADR-0005.

## U-5 — VS Code terminal capture limits (stable API)
- **Fact:** stable VS Code API cannot observe output of arbitrary user terminals.
  Only extension-created terminals (via `Pseudoterminal`) or extension-executed tasks
  are observable.
- **Impact:** `command.failed` events from user-typed terminal commands may be missing
  in the VS Code path.
- **Mitigation (per spec: "handle unsupported terminal integrations gracefully"):**
  capture extension-created terminals + diagnostics + build output + CLI-run commands;
  sidebar clearly shows terminal-capture capability status; CLI (`chronos run`) is the
  reliable capture path. Validate assumption with an API spike in M2.

## U-6 — Chrome MV3 constraints
- **Fact:** service workers are ephemeral; `chrome.debugger` requires a visible
  permission infobar on attach; `chrome.devtools` APIs only exist in a DevTools context.
- **Impact:** console/network capture likely needs the debugger API (per-tab explicit
  attach — acceptable: spec requires explicit attachment) with UX for the infobar;
  background state must survive worker suspension (persist in `chrome.storage`).
- **Mitigation:** prototype attach/detach flow early in M2; side panel as primary UI.

## U-7 — Windows port→process attribution
- **Fact:** `Get-NetTCPConnection`/`netstat`/`Get-Process` disagree under elevation and
  with PID reuse; WSL/Docker ports complicate ownership.
- **Impact:** `port.in_use` evidence quality (AT-1.7, AT-D3).
- **Mitigation:** OS adapter with fallback chain (netstat -ano → Get-NetTCPConnection →
  psutil), mark confidence in payload, cross-check in tests.

## U-8 — Tree-sitter grammar availability on Windows
- **Fact:** `tree-sitter` core + language wheels must install cleanly for Python 3.12+
  on win-amd64; some grammars lack prebuilt wheels.
- **Impact:** code-aware chunking (M4 semantic memory).
- **Mitigation:** pin grammar versions that ship wheels; fallback to regex/AST-lite
  chunker behind the same interface (documented as degraded mode).

## U-9 — Native messaging for Chrome extension (production path)
- **Fact:** spec prefers native messaging; requires per-OS host manifests + host
  registration, more packaging work than loopback HTTP.
- **Impact:** M2 uses loopback HTTP with pairing token (allowed by spec as interim);
  native messaging scheduled M6.
- **Resolution:** confirm in M2 security review; document residual risk (CSRF-style
  drive-by mitigated by Origin/header checks).

## U-10 — Prisma `latest` is an RC (`8.0.0-rc.43`)
- **Fact:** npm dist-tag `latest` for `prisma` points at 8.0.0-rc.43 while
  `@prisma/client` latest is 7.10.1.
- **Mitigation:** pin both to 7.10.1 (ADR-0003); revisit when Prisma 8 is stable.

## U-11 — Scale of first vertical workflow fixture
- **Fact:** AT-D requires a real failing app (occupied port). Fixture choice (Node HTTP
  server vs Python uvicorn app vs real user project) affects realism vs determinism.
- **Mitigation:** ship `evaluations/scenarios/port-conflict/` fixture app (Node) that
  is genuinely run and genuinely fails; keep scenarios extensible for user projects.
