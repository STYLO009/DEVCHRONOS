// End-to-end smoke test of the DevChronos control-plane API (real HTTP, real DB).
// Run: node apps/web/e2e-smoke.mjs   (server must be running on 127.0.0.1:3000)
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const BASE = process.env["E2E_BASE_URL"] ?? "http://127.0.0.1:3000";
let passed = 0;

function ok(msg) {
  passed += 1;
  console.log(`OK:   ${msg}`);
}
function fail(msg) {
  console.error(`FAIL: ${msg}`);
  process.exit(1);
}
function assert(cond, msg) {
  if (!cond) fail(msg);
}

/** Minimal cookie jar (name=value per Set-Cookie, good enough for Auth.js). */
const cookies = new Map();
function absorb(res) {
  for (const sc of res.headers.getSetCookie?.() ?? []) {
    const pair = sc.split(";")[0];
    const idx = pair.indexOf("=");
    cookies.set(pair.slice(0, idx).trim(), pair.slice(idx + 1).trim());
  }
}
function cookieHeader() {
  return [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}
async function req(method, url, { body, headers = {}, form, auth } = {}) {
  const h = { ...headers };
  if (cookies.size) h["cookie"] = cookieHeader();
  if (auth) h["authorization"] = `Bearer ${auth}`;
  let payload;
  if (form) {
    h["content-type"] = "application/x-www-form-urlencoded";
    payload = new URLSearchParams(form).toString();
  } else if (body !== undefined) {
    h["content-type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${BASE}${url}`, { method, headers: h, body: payload, redirect: "manual" });
  absorb(res);
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* HTML or empty */
  }
  return { status: res.status, json, text };
}
async function expectStatus(method, url, expected, what, opts) {
  const r = await req(method, url, opts);
  if (r.status !== expected) {
    fail(`${what}: expected ${expected} got ${r.status} — ${r.text.slice(0, 300)}`);
  }
  return r;
}

const email = `e2e-${Date.now().toString(36)}@devchronos.test`;
const password = "e2e-password-123";

// 1. Health (no auth)
{
  const r = await req("GET", "/api/v1/health");
  assert(r.status === 200 && r.json?.status === "ok" && r.json?.database === "ok", `health: ${r.text}`);
  ok(`health: status=${r.json.status} database=${r.json.database}`);
}

// 2. Register
{
  const r = await expectStatus("POST", "/api/v1/auth/register", 201, "register", {
    body: { email, password, name: "E2E" },
  });
  ok(`register: 201 userId=${r.json.userId}`);
}

// 3. Auth.js credentials login → session cookie
{
  const csrf = await req("GET", "/api/auth/csrf");
  assert(csrf.json?.csrfToken, `csrf: ${csrf.text}`);
  const login = await req("POST", "/api/auth/callback/credentials", {
    headers: { accept: "application/json" },
    form: {
      csrfToken: csrf.json.csrfToken,
      email,
      password,
      callbackUrl: `${BASE}/`,
      json: "true",
    },
  });
  // Success = session cookie issued; verify authoritatively via /api/auth/session.
  assert(login.status === 302 || login.status === 200, `login: status=${login.status} body=${login.text.slice(0, 300)}`);
  const session = await req("GET", "/api/auth/session");
  assert(session.json?.user?.email === email, `session: ${session.text.slice(0, 300)}`);
  assert([...cookies.keys()].some((k) => k.startsWith("authjs"), `no authjs session cookie: ${[...cookies.keys()]}`));
  ok("login: session cookie acquired");
}

// 4. Create workspace (real temp dir) + duplicate root → 409
const wsDir = mkdtempSync(path.join(tmpdir(), "devchronos-e2e-"));
let wsId;
{
  const r = await expectStatus("POST", "/api/v1/workspaces", 201, "workspace create", {
    body: { name: "e2e-ws", rootPath: wsDir },
  });
  wsId = r.json.workspace.id;
  assert(wsId, `workspace id missing: ${r.text}`);
  ok(`workspace: created id=${wsId}`);
  await expectStatus("POST", "/api/v1/workspaces", 409, "duplicate workspace root", {
    body: { name: "dup", rootPath: wsDir },
  });
  ok("workspace: duplicate root rejected (409)");
}

// 5. Pairing code → exchange → replay rejected
let clientToken;
{
  const r = await expectStatus("POST", `/api/v1/workspaces/${wsId}/pairing-codes`, 201, "pairing code", {
    body: {},
  });
  assert(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(r.json.code), `code format: ${r.json.code}`);
  ok(`pairing code issued: ${r.json.code}`);

  const ex = await expectStatus("POST", "/api/v1/pairing/exchange", 201, "pairing exchange", {
    body: { code: r.json.code, kind: "bridge", displayName: "e2e-bridge" },
  });
  clientToken = ex.json.clientToken;
  assert(clientToken && ex.json.workspaceId === wsId, `exchange: ${ex.text}`);
  ok(`pairing exchange: clientId=${ex.json.clientId} scopes=${ex.json.scopes.join(",")}`);

  await expectStatus("POST", "/api/v1/pairing/exchange", 409, "pairing replay", {
    body: { code: r.json.code, kind: "bridge", displayName: "replay" },
  });
  ok("pairing replay rejected (409 — single use)");
}

// 6. Ingest + idempotent replay + missing token
const event = {
  eventId: crypto.randomUUID(),
  workspaceId: wsId,
  ts: new Date().toISOString(),
  source: "bridge",
  type: "command.failed",
  correlationId: crypto.randomUUID(),
  schemaVersion: 1,
  payload: {
    argv: ["bun", "run", "test"],
    exitCode: 1,
    durationMs: 1234,
    stderrExcerpt: "FAILED tests=3 API_KEY=abcdef123456",
  },
};
{
  const r = await expectStatus("POST", "/api/v1/events", 200, "ingest", {
    body: { events: [event] },
    auth: clientToken,
  });
  assert(r.json.accepted === 1, `ingest: ${r.text}`);
  ok(`ingest: accepted=${r.json.accepted} duplicates=${r.json.duplicates}`);

  const r2 = await expectStatus("POST", "/api/v1/events", 200, "ingest replay", {
    body: { events: [event] },
    auth: clientToken,
  });
  assert(r2.json.accepted === 0 && r2.json.duplicates === 1, `idempotency: ${r2.text}`);
  ok("ingest replay: accepted=0 duplicates=1 (AT-1.5 idempotent over HTTP)");

  await expectStatus("POST", "/api/v1/events", 401, "ingest without token", {
    body: { events: [event] },
  });
  ok("ingest without token rejected (401)");
}

// 7. Journal readback — redaction at rest (AT-1.6)
{
  const r = await expectStatus("GET", `/api/v1/workspaces/${wsId}/events`, 200, "journal read");
  const mine = r.json.items.find((e) => e.id === event.eventId);
  assert(mine, "event not found in journal");
  const stored = JSON.stringify(mine.payload);
  assert(!stored.includes("abcdef123456"), `secret not redacted at rest: ${stored}`);
  assert(stored.includes("REDACTED"), `expected REDACTED marker: ${stored}`);
  assert(r.json.items.length === 1, `expected exactly 1 event after replay, got ${r.json.items.length}`);
  ok("journal: event present once, secret redacted at rest (AT-1.6)");
}

// 8. Revoke client → token rejected
{
  const clients = await expectStatus("GET", `/api/v1/workspaces/${wsId}/clients`, 200, "clients list");
  const mine = clients.json.items[0];
  assert(mine && !mine.revokedAt, `no active client found: ${clients.text}`);
  await expectStatus("DELETE", `/api/v1/workspaces/${wsId}/clients/${mine.id}`, 200, "revoke");
  await expectStatus("POST", "/api/v1/events", 401, "ingest after revoke", {
    body: { events: [event] },
    auth: clientToken,
  });
  ok("client revoked: token rejected immediately (401)");
}

// 9. Second user cannot read the first user's workspace (403)
{
  const email2 = `e2e2-${Date.now().toString(36)}@devchronos.test`;
  await expectStatus("POST", "/api/v1/auth/register", 201, "register user 2", {
    body: { email: email2, password },
  });
  cookies.clear();
  const csrf = await req("GET", "/api/auth/csrf");
  const login = await req("POST", "/api/auth/callback/credentials", {
    headers: { accept: "application/json" },
    form: { csrfToken: csrf.json.csrfToken, email: email2, password, json: "true" },
  });
  assert(login.status === 302 || login.status === 200, `login user 2: status=${login.status}`);
  const session2 = await req("GET", "/api/auth/session");
  assert(session2.json?.user?.email === email2, `session user 2: ${session2.text.slice(0, 300)}`);
  await expectStatus("GET", `/api/v1/workspaces/${wsId}/events`, 403, "foreign workspace read");
  ok("foreign workspace access denied (403)");
}

console.log(`\nE2E SMOKE TEST PASSED (${passed} checks)`);
