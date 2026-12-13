// Full-stack AT-1.3 E2E: real API issues a pairing code → real bridge CLI pairs →
// bridge ingests an event over its loopback HTTP → event lands redacted in the journal.
// Run: node apps/web/e2e-pair-bridge.mjs   (Next server must run on 127.0.0.1:3000)
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const BASE = process.env["E2E_BASE_URL"] ?? "http://127.0.0.1:3000";
const REPO = process.env["E2E_REPO_ROOT"] ?? process.cwd();
const BRIDGE_PORT = 7799;

function ok(msg) {
  console.log(`OK:   ${msg}`);
}
function fail(msg) {
  console.error(`FAIL: ${msg}`);
  process.exit(1);
}
function assert(cond, msg) {
  if (!cond) fail(msg);
}

const cookies = new Map();
function absorb(res) {
  for (const sc of res.headers.getSetCookie?.() ?? []) {
    const pair = sc.split(";")[0];
    const i = pair.indexOf("=");
    cookies.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
  }
}
async function req(method, url, { body, headers = {}, form, auth } = {}) {
  const h = { ...headers, cookie: [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ") };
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
    /* non-JSON */
  }
  return { status: res.status, json, text };
}
function bridge(cmd, dataDir) {
  return execFileSync("uv", [...cmd, "--data-dir", dataDir], {
    cwd: REPO,
    encoding: "utf8",
    shell: process.platform === "win32",
    timeout: 60_000,
  });
}

const dataDir = mkdtempSync(path.join(tmpdir(), "devchronos-bridge-e2e-"));
let bridgeProc = null;
const email = `pair-${Date.now().toString(36)}@devchronos.test`;
const password = "e2e-password-123";

try {
  // --- 1. API side: register, login, workspace, pairing code ---
  const reg = await req("POST", "/api/v1/auth/register", { body: { email, password } });
  assert(reg.status === 201, `register: ${reg.status} ${reg.text}`);
  const csrf = await req("GET", "/api/auth/csrf");
  await req("POST", "/api/auth/callback/credentials", {
    headers: { accept: "application/json" },
    form: { csrfToken: csrf.json.csrfToken, email, password, json: "true" },
  });
  const session = await req("GET", "/api/auth/session");
  assert(session.json?.user?.email === email, `login failed: ${session.text.slice(0, 200)}`);
  ok("API: registered + logged in");

  const wsDir = mkdtempSync(path.join(tmpdir(), "devchronos-pair-ws-"));
  const ws = await req("POST", "/api/v1/workspaces", { body: { name: "pair-e2e", rootPath: wsDir } });
  assert(ws.status === 201, `workspace: ${ws.status} ${ws.text}`);
  const wsId = ws.json.workspace.id;
  ok(`API: workspace ${wsId}`);

  const pc = await req("POST", `/api/v1/workspaces/${wsId}/pairing-codes`, { body: {} });
  assert(pc.status === 201 && pc.json.code, `pairing code: ${pc.status} ${pc.text}`);
  ok(`API: pairing code ${pc.json.code}`);

  // --- 2. Bridge side: pair against the real API ---
  const pairOut = bridge(["run", "devchronos-bridge", "pair", "--code", pc.json.code, "--api-url", BASE], dataDir);
  const status = JSON.parse(bridge(["run", "devchronos-bridge", "status"], dataDir));
  assert(status.paired === true, `bridge not paired: ${JSON.stringify(status)}`);
  assert(status.workspaceId === wsId, `bridge workspace mismatch: ${JSON.stringify(status)}`);
  ok(`BRIDGE: paired via one-time code (workspaceId=${status.workspaceId})`);
  void pairOut;

  // Config must hold the client token but `status` must never print it.
  const cfg = JSON.parse(readFileSync(path.join(dataDir, "config.json"), "utf8"));
  assert(cfg.clientToken && cfg.clientToken.length >= 32, "clientToken missing from config");
  assert(!JSON.stringify(status).includes(cfg.clientToken), "status output leaked the token");
  ok("BRIDGE: client token stored locally, never printed");

  // --- 3. Start the bridge server and ingest an event through it ---
  bridgeProc = spawn("uv", ["run", "devchronos-bridge", "serve", "--port", String(BRIDGE_PORT), "--api-url", BASE], {
    cwd: REPO,
    shell: process.platform === "win32",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, BRIDGE_DATA_DIR: dataDir },
  });
  let bridgeLog = "";
  bridgeProc.stdout.on("data", (d) => (bridgeLog += d));
  bridgeProc.stderr.on("data", (d) => (bridgeLog += d));

  let healthy = false;
  for (let i = 0; i < 40; i++) {
    try {
      const h = await fetch(`http://127.0.0.1:${BRIDGE_PORT}/v1/health`);
      if (h.ok) {
        healthy = true;
        break;
      }
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  assert(healthy, `bridge health failed. log:\n${bridgeLog}`);
  ok("BRIDGE: /v1/health 200 on 127.0.0.1");

  const cfg2 = JSON.parse(readFileSync(path.join(dataDir, "config.json"), "utf8"));
  const event = {
    eventId: crypto.randomUUID(),
    workspaceId: wsId,
    ts: new Date().toISOString(),
    source: "bridge",
    type: "command.failed",
    correlationId: crypto.randomUUID(),
    schemaVersion: 1,
    payload: {
      argv: ["uv", "run", "pytest", "-q"],
      exitCode: 1,
      durationMs: 987,
      stderrExcerpt: "FAILED secret=sk-proj-abcdefghij1234567890ABCD",
    },
  };
  const ingest = await fetch(`http://127.0.0.1:${BRIDGE_PORT}/v1/events`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-chronos-local-token": cfg2.localToken,
      "x-chronos-timestamp": String(Math.floor(Date.now() / 1000)),
    },
    body: JSON.stringify({ events: [event] }),
  });
  const ingestBody = await ingest.json().catch(() => null);
  assert(ingest.status === 202 || ingest.status === 200, `bridge ingest: ${ingest.status} ${JSON.stringify(ingestBody)}`);
  assert(ingestBody?.accepted === 1, `bridge ingest body: ${JSON.stringify(ingestBody)}`);
  ok(`BRIDGE: event accepted (status=${ingest.status}, queued=${ingestBody.queued ?? 0})`);

  // Local token required
  const noTok = await fetch(`http://127.0.0.1:${BRIDGE_PORT}/v1/events`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-chronos-timestamp": String(Math.floor(Date.now() / 1000)) },
    body: JSON.stringify({ events: [event] }),
  });
  assert(noTok.status === 401, `expected 401 without local token, got ${noTok.status}`);
  ok("BRIDGE: ingest without local token rejected (401)");

  // --- 4. Verify the event reached the API journal, redacted ---
  let stored = null;
  for (let i = 0; i < 30; i++) {
    const journal = await req("GET", `/api/v1/workspaces/${wsId}/events`);
    stored = journal.json?.items?.find((e) => e.id === event.eventId) ?? null;
    if (stored) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  assert(stored, `event never reached the journal (bridge log:\n${bridgeLog.slice(-2000)})`);
  const payload = JSON.stringify(stored.payload);
  assert(!payload.includes("sk-proj-abcdefghij1234567890ABCD"), `secret not redacted: ${payload}`);
  assert(payload.includes("REDACTED"), `no REDACTED marker: ${payload}`);
  ok("JOURNAL: event arrived via bridge, secret redacted (AT-1.6 both sides)");

  // Idempotent replay at the bridge (same timestamp nonce → 409, replay protection)
  const replay = await fetch(`http://127.0.0.1:${BRIDGE_PORT}/v1/events`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-chronos-local-token": cfg2.localToken,
      "x-chronos-timestamp": String(Math.floor(Date.now() / 1000)),
    },
    body: JSON.stringify({ events: [event] }),
  });
  assert(replay.status === 409, `expected 409 on exact-timestamp replay, got ${replay.status}`);
  ok("BRIDGE: exact-timestamp replay rejected (409)");

  console.log("\nFULL-STACK BRIDGE E2E PASSED (AT-1.3 / AT-1.6 / AT-1.8 sync path)");
} finally {
  if (bridgeProc) {
    // On Windows the spawn uses shell:true, so bridgeProc.pid is the cmd
    // wrapper — a plain kill() leaves `uv run` + python alive holding the
    // inherited stdio pipes, and the process never exits. Kill the whole tree.
    try {
      if (process.platform === "win32") {
        execFileSync("taskkill", ["/pid", String(bridgeProc.pid), "/T", "/F"], {
          stdio: "ignore",
        });
      } else {
        bridgeProc.kill("SIGKILL");
      }
    } catch {
      /* already dead */
    }
  }
  rmSync(dataDir, { recursive: true, force: true });
}
