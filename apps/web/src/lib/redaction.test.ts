import { describe, expect, it } from "vitest";
import { REDACTED, redactPayload } from "@/lib/redaction";

/**
 * Redaction tests (docs/EVENT-PROTOCOL.md §4, AT-1.6).
 * Mirrored in services/local-bridge/tests/test_redaction.py — keep in sync.
 */

const SECRETS = {
  jwt: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
  openaiKey: "sk-proj-abcdefghij1234567890ABCDEFGHIJ",
  githubToken: "ghp_abcdefghijklmnopqrstuvwxyz123456",
  awsKey: "AKIAIOSFODNN7EXAMPLE",
  bearer: "Bearer abcdefghijklmnopqrstuvwxyz012345",
  urlCreds: "postgresql://devchronos:s3cr3t-pass@127.0.0.1:5435/db",
  envAssign: 'API_KEY=abcdef123456',
  pemKey: "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----",
};

function allSecretsIn(text: string): string[] {
  const found: string[] = [];
  for (const [name, value] of Object.entries(SECRETS)) {
    if (text.includes(value)) found.push(name);
  }
  return found;
}

describe("redactPayload", () => {
  it("redacts every known secret shape from strings", () => {
    for (const [name, value] of Object.entries(SECRETS)) {
      const result = redactPayload({ output: `line\n${value}\nmore` });
      expect(result.redacted, `${name} should be redacted`).toBe(true);
      expect(allSecretsIn(JSON.stringify(result.value))).toEqual([]);
      expect(result.ruleHits.length).toBeGreaterThan(0);
    }
  });

  it("redacts by key name regardless of content", () => {
    const result = redactPayload({
      password: "hunter2",
      nested: { apiKey: "not-a-pattern", Authorization: "Bearer xyz" },
      safe: "value",
    });
    expect(result.redacted).toBe(true);
    expect(result.value).toEqual({
      password: REDACTED,
      nested: { apiKey: REDACTED, Authorization: REDACTED },
      safe: "value",
    });
    expect(result.ruleHits).toContain("key_name:password");
  });

  it("leaves clean payloads untouched", () => {
    const payload = {
      command: ["git", "status"],
      exitCode: 0,
      stderr: "error: pathspec 'foo' did not match",
      files: [{ path: "src/index.ts", status: "M" }],
    };
    const result = redactPayload(payload);
    expect(result.redacted).toBe(false);
    expect(result.value).toEqual(payload);
    expect(result.ruleHits).toEqual([]);
  });

  it("handles arrays, null, numbers, and deep nesting", () => {
    const deep = { a: { b: { c: { d: { e: { f: { g: { h: { i: { token: "x" } } } } } } } } } };
    const result = redactPayload({
      list: [1, "ghp_abcdefghijklmnopqrstuvwxyz123456", null, { n: true }],
      deep,
    });
    expect(result.redacted).toBe(true);
    expect(JSON.stringify(result.value)).not.toContain("ghp_");
    // Depth cap: beyond MAX_DEPTH (8) values pass through unmodified.
    expect(result.value.deep.a.b.c.d.e.f.g.h.i.token).toBe("x");
  });

  it("redacts env-style assignments keeping the variable name", () => {
    const result = redactPayload({ output: "export SECRET_TOKEN=supersecretvalue123" });
    expect(result.redacted).toBe(true);
    const text = JSON.stringify(result.value);
    expect(text).not.toContain("supersecretvalue123");
    expect(text).toContain("SECRET_TOKEN=");
  });

  it("never throws on hostile input", () => {
    const circular: Record<string, unknown> = { name: "x" };
    circular["self"] = circular;
    expect(() => redactPayload(circular)).not.toThrow();
    expect(() => redactPayload(undefined)).not.toThrow();
    expect(() => redactPayload("sk-abcdefghijklmnop")).not.toThrow();
  });
});
