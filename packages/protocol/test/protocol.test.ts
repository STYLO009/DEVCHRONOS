import { describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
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
      expect(onDisk, `drift detected in ${rel} — run: bun run gen`).toBe(content);
    }
  });

  it("fails when a generated file is tampered with (negative control)", () => {
    const tampered = JSON.parse(readFileSync(join(SCHEMAS_DIR, "envelope.schema.json"), "utf8"));
    tampered.properties.schemaVersion = { type: "string" };
    const current = buildSchemas().get("envelope.schema.json")!;
    expect(JSON.stringify(tampered, null, 2) + "\n").not.toBe(current);
  });
});

/**
 * AT-1.9 end-to-end: the real `protocol:check` chain (gen + gen:py + git diff)
 * must FAIL when the zod source drifts from the committed generated artifacts,
 * and the tree must be restored afterwards. Runs sequentially in this file so it
 * cannot race the on-disk schema assertions above.
 */
describe("protocol:check gate (AT-1.9)", () => {
  const protocolDir = resolve(SCHEMAS_DIR, "..");
  const envelopeSrc = join(protocolDir, "src", "envelope.ts");

  it(
    "check fails on source/generated drift and passes again after restore",
    () => {
      const original = readFileSync(envelopeSrc, "utf8");

      // Was the generated state clean before we started? (avoid false positives
      // when a developer has legitimate uncommitted schema work in the tree)
      let baselineClean = true;
      try {
        execSync("git diff --exit-code -- schemas py", { cwd: protocolDir, stdio: "pipe" });
      } catch {
        baselineClean = false;
      }

      // Benign schema change: a new optional envelope field.
      const mutated = original.replace(
        "redacted: z.boolean(),",
        'redacted: z.boolean(),\n  driftProbe: z.string().optional(), // AT-1.9 negative control',
      );
      expect(mutated, "anchor for drift mutation not found in envelope.ts").not.toBe(original);

      let checkFailed = false;
      let output: string;
      try {
        writeFileSync(envelopeSrc, mutated);
        output = execSync("bun run check", {
          cwd: protocolDir,
          encoding: "utf8",
          stdio: "pipe",
          timeout: 180_000,
        });
      } catch (error) {
        checkFailed = true;
        const e = error as { stdout?: string; stderr?: string };
        output = `${e.stdout ?? ""}${e.stderr ?? ""}`;
      } finally {
        // Always restore source and regenerate artifacts from it.
        writeFileSync(envelopeSrc, original);
        execSync("bun run gen && bun run gen:py", {
          cwd: protocolDir,
          encoding: "utf8",
          stdio: "pipe",
          timeout: 180_000,
        });
      }

      expect(checkFailed, `bun run check should have failed on drift. output:\n${output}`).toBe(
        true,
      );

      // Positive control after restore: on-disk schemas match the zod source…
      for (const [rel, content] of buildSchemas()) {
        expect(readFileSync(join(SCHEMAS_DIR, rel), "utf8"), `restored drift in ${rel}`).toBe(
          content,
        );
      }
      // …and, if the tree started clean, the git-level gate passes again.
      if (baselineClean) {
        expect(() =>
          execSync("git diff --exit-code -- schemas py", { cwd: protocolDir, stdio: "pipe" }),
        ).not.toThrow();
      }
    },
    240_000,
  );
});
