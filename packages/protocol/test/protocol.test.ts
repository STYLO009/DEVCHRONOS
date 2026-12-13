import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  EventBatch,
  isKnownEventType,
  parseEnvelope,
  parseEvent,
  parseEventAs,
} from "../src/index";
import { buildSchemas, SCHEMAS_DIR } from "../scripts/gen-schemas";

function validEvent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    eventId: "8f9c2a1e-4b3d-4e2a-9c1f-0d2e3f4a5b6c",
    workspaceId: "wsp_test",
    sessionId: "ses_1",
    ts: "2026-12-13T10:22:31.412Z",
    source: "bridge",
    type: "command.failed",
    correlationId: "cor_1",
    schemaVersion: 1,
    payload: {
      argv: ["node", "server.js"],
      cwd: "C:/work/app",
      exitCode: 1,
      durationMs: 1234,
      stderrExcerpt: "Error: listen EADDRINUSE: address already in use :::3000",
    },
    meta: { redacted: true, seq: 7, truncated: false },
    ...overrides,
  };
}

describe("event envelope", () => {
  it("accepts a valid event and validates its payload", () => {
    const event = parseEvent(validEvent());
    expect(event.type).toBe("command.failed");
    expect((event.payload as { exitCode: number }).exitCode).toBe(1);
  });

  it("rejects a non-UUID eventId (idempotency key invariant)", () => {
    expect(() => parseEvent(validEvent({ eventId: "not-a-uuid" }))).toThrow();
  });

  it("rejects an unknown event type", () => {
    expect(() => parseEvent(validEvent({ type: "evil.exec" }))).toThrow();
    expect(isKnownEventType("evil.exec")).toBe(false);
    expect(isKnownEventType("command.failed")).toBe(true);
  });

  it("rejects a wrong schemaVersion", () => {
    expect(() => parseEvent(validEvent({ schemaVersion: 2 }))).toThrow();
  });

  it("rejects a payload whose shape does not match its type", () => {
    const bad = validEvent();
    (bad.payload as Record<string, unknown>).port = "not-a-number";
    bad.type = "port.in_use";
    expect(() => parseEvent(bad)).toThrow();
  });

  it("rejects path traversal in payload paths", () => {
    const bad = validEvent({
      type: "file.modified",
      payload: { relPath: "../../etc/passwd", changeKind: "modified" },
    });
    expect(() => parseEvent(bad)).toThrow(/traversal/);
  });

  it("rejects absolute paths in workspace-relative fields", () => {
    const bad = validEvent({
      type: "file.modified",
      payload: { relPath: "C:/Windows/system32/evil.dll", changeKind: "modified" },
    });
    expect(() => parseEvent(bad)).toThrow();
  });

  it("parseEventAs narrows type and rejects mismatches", () => {
    const event = parseEventAs(validEvent(), "command.failed");
    expect(event.type).toBe("command.failed");
    expect(() => parseEventAs(validEvent(), "session.started")).toThrow(/expected event type/);
  });

  it("parseEnvelope skips payload validation (used for pre-checks only)", () => {
    const env = parseEnvelope(validEvent({ payload: { anything: true } }));
    expect(env.type).toBe("command.failed");
  });
});

describe("event batch", () => {
  it("accepts 1..100 events and rejects empty batches", () => {
    expect(() => EventBatch.parse({ events: [validEvent()] })).not.toThrow();
    expect(() => EventBatch.parse({ events: [] })).toThrow();
    const tooMany = Array.from({ length: 101 }, (_, i) =>
      validEvent({ eventId: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}` }),
    );
    expect(() => EventBatch.parse({ events: tooMany })).toThrow();
  });
});

describe("generated JSON Schema drift (AT-1.9)", () => {
  it("schemas/ on disk match the current zod contracts", () => {
    const expected = buildSchemas();
    expect(expected.size).toBeGreaterThan(10);
    for (const [rel, content] of expected) {
      const onDisk = readFileSync(join(SCHEMAS_DIR, rel), "utf8");
      expect(onDisk, `drift detected in ${rel} — run: pnpm gen`).toBe(content);
    }
  });

  it("fails when a generated file is tampered with (negative control)", () => {
    const tampered = JSON.parse(readFileSync(join(SCHEMAS_DIR, "envelope.schema.json"), "utf8"));
    tampered.properties.schemaVersion = { type: "string" };
    const current = buildSchemas().get("envelope.schema.json")!;
    expect(JSON.stringify(tampered, null, 2) + "\n").not.toBe(current);
  });
});
