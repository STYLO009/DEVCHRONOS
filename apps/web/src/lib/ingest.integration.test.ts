import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { ingestEvents } from "@/lib/ingest";
import { hashPassword } from "@/lib/password";
import { sha256Hex, randomToken } from "@/lib/tokens";
import type { Prisma } from "@/generated/prisma/client";

/**
 * Event journal integration tests (AT-1.5 idempotency, AT-1.6 redaction-at-rest,
 * workspace isolation). Runs against the real Postgres test database.
 */

let userId: string;
let workspaceId: string;
let token: string;

/** Test-only purge: the append-only trigger requires an explicit session opt-in. */
async function purgeJournal(): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SET LOCAL devchronos.allow_purge = on`;
    await tx.$executeRaw`DELETE FROM "Event"`;
  });
}

function makeEvent(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    eventId: randomUUID(),
    workspaceId,
    ts: new Date().toISOString(),
    source: "bridge",
    type: "command.failed",
    correlationId: randomUUID(),
    schemaVersion: 1,
    payload: {
      argv: ["pytest", "-q"],
      exitCode: 1,
      durationMs: 42,
      stderrExcerpt: "AssertionError: boom",
    },
    ...overrides,
  };
}

beforeEach(async () => {
  // Clean slate (child tables first).
  await prisma.auditLog.deleteMany({});
  await purgeJournal();
  await prisma.devSession.deleteMany({});
  await prisma.pairingCode.deleteMany({});
  await prisma.pairedClient.deleteMany({});
  await prisma.workspace.deleteMany({});
  await prisma.user.deleteMany({});

  const user = await prisma.user.create({
    data: { email: `t-${randomUUID()}@test.local`, passwordHash: await hashPassword("test-password-1") },
  });
  userId = user.id;
  const workspace = await prisma.workspace.create({
    data: {
      name: "test-ws",
      rootPath: "C:\\test\\project",
      rootPathHash: "c:\\test\\project",
      platform: "win32",
      ownerId: userId,
    },
  });
  workspaceId = workspace.id;
  token = randomToken();
  await prisma.pairedClient.create({
    data: {
      clientId: "client_test1",
      workspaceId,
      kind: "bridge",
      displayName: "test bridge",
      tokenHash: sha256Hex(token),
      scopes: ["events:write"],
    },
  });
});

afterEach(async () => {
  await prisma.auditLog.deleteMany({});
  await purgeJournal();
  await prisma.devSession.deleteMany({});
  await prisma.pairingCode.deleteMany({});
  await prisma.pairedClient.deleteMany({});
  await prisma.workspace.deleteMany({});
  await prisma.user.deleteMany({});
});

describe("ingestEvents", () => {
  it("accepts a valid batch and persists it", async () => {
    const event = makeEvent();
    const result = await ingestEvents({ token, batch: { events: [event] } });
    expect(result).toMatchObject({ ok: true, accepted: 1, duplicates: 0 });

    const row = await prisma.event.findUnique({ where: { id: event["eventId"] as string } });
    expect(row).not.toBeNull();
    expect(row?.type).toBe("command.failed");
    expect(row?.workspaceId).toBe(workspaceId);
    expect(row?.redacted).toBe(false);
  });

  it("is idempotent: replaying the same eventId never duplicates (AT-1.5)", async () => {
    const event = makeEvent();
    const batch = { events: [event] };

    const first = await ingestEvents({ token, batch });
    expect(first).toMatchObject({ ok: true, accepted: 1, duplicates: 0 });

    const second = await ingestEvents({ token, batch });
    expect(second).toMatchObject({ ok: true, accepted: 0, duplicates: 1 });

    const third = await ingestEvents({ token, batch });
    expect(third).toMatchObject({ ok: true, accepted: 0, duplicates: 1 });

    const count = await prisma.event.count({ where: { id: event["eventId"] as string } });
    expect(count).toBe(1);
  });

  it("deduplicates repeated eventIds within one batch", async () => {
    const event = makeEvent();
    const result = await ingestEvents({ token, batch: { events: [event, event] } });
    expect(result).toMatchObject({ ok: true, accepted: 1 });
    expect(await prisma.event.count()).toBe(1);
  });

  it("redacts secrets before persistence (AT-1.6 defense in depth)", async () => {
    const event = makeEvent({
      payload: {
        argv: ["curl", "-H", "Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345"],
        exitCode: 0,
        durationMs: 10,
        stderrExcerpt: "API_KEY=abcdef123456",
      },
    });
    const result = await ingestEvents({ token, batch: { events: [event] } });
    expect(result).toMatchObject({ ok: true, accepted: 1 });

    const row = await prisma.event.findUnique({ where: { id: event["eventId"] as string } });
    expect(row?.redacted).toBe(true);
    const stored = JSON.stringify(row?.payload);
    expect(stored).not.toContain("abcdefghijklmnopqrstuvwxyz012345");
    expect(stored).not.toContain("abcdef123456");
    expect(stored).toContain("«REDACTED»");
  });

  it("rejects events whose workspace does not match the client", async () => {
    const event = makeEvent({ workspaceId: randomUUID() });
    const result = await ingestEvents({ token, batch: { events: [event] } });
    expect(result).toMatchObject({ ok: true, accepted: 0 });
    if (result.ok) {
      expect(result.rejected).toHaveLength(1);
      expect(result.rejected[0]?.code).toBe("forbidden");
    }
    expect(await prisma.event.count()).toBe(0);
  });

  it("rejects unknown event types and bad envelopes at batch level", async () => {
    const badType = makeEvent({ type: "not.a.real.type" });
    const badId = makeEvent({ eventId: "not-a-uuid" });
    // Envelope validation runs on the whole batch: one bad envelope → 400.
    const result = await ingestEvents({ token, batch: { events: [badType] } });
    expect(result).toMatchObject({ ok: false, error: "validation_failed" });
    const result2 = await ingestEvents({ token, batch: { events: [badId] } });
    expect(result2).toMatchObject({ ok: false, error: "validation_failed" });
    expect(await prisma.event.count()).toBe(0);
  });

  it("rejects events whose payload fails type-specific validation", async () => {
    const badPayload = makeEvent({ payload: { nope: true } }); // missing argv/exitCode/durationMs
    const result = await ingestEvents({ token, batch: { events: [badPayload] } });
    expect(result).toMatchObject({ ok: true, accepted: 0 });
    if (result.ok) {
      expect(result.rejected).toHaveLength(1);
      expect(result.rejected[0]?.code).toBe("validation_failed");
    }
    expect(await prisma.event.count()).toBe(0);
  });

  it("rejects events referencing a session from another workspace", async () => {
    const foreignWorkspace = await prisma.workspace.create({
      data: {
        name: "foreign-ws",
        rootPath: "C:\\foreign\\project",
        rootPathHash: "c:\\foreign\\project",
        platform: "win32",
        ownerId: userId,
      },
    });
    const foreignSession = await prisma.devSession.create({
      data: { workspaceId: foreignWorkspace.id, origin: "cli" },
    });
    const event = makeEvent({ sessionId: foreignSession.id });
    const result = await ingestEvents({ token, batch: { events: [event] } });
    expect(result).toMatchObject({ ok: true, accepted: 0 });
    if (result.ok) expect(result.rejected[0]?.code).toBe("forbidden");
  });

  it("accepts events for a session in the same workspace", async () => {
    const session = await prisma.devSession.create({
      data: { workspaceId, origin: "cli" },
    });
    const event = makeEvent({ sessionId: session.id });
    const result = await ingestEvents({ token, batch: { events: [event] } });
    expect(result).toMatchObject({ ok: true, accepted: 1 });
  });

  it("rejects unknown/revoked tokens", async () => {
    const result = await ingestEvents({ token: "wrong-token", batch: { events: [makeEvent()] } });
    expect(result).toMatchObject({ ok: false, error: "unauthorized" });

    await prisma.pairedClient.updateMany({
      where: { clientId: "client_test1" },
      data: { revokedAt: new Date() },
    });
    const afterRevoke = await ingestEvents({ token, batch: { events: [makeEvent()] } });
    expect(afterRevoke).toMatchObject({ ok: false, error: "unauthorized" });
  });

  it("rejects malformed batches", async () => {
    const result = await ingestEvents({ token, batch: { events: "nope" } });
    expect(result).toMatchObject({ ok: false, error: "validation_failed" });
  });

  it("journal is append-only at the database level (UPDATE/DELETE blocked)", async () => {
    const event = makeEvent();
    await ingestEvents({ token, batch: { events: [event] } });

    await expect(
      prisma.$executeRaw`UPDATE "Event" SET type = 'tampered' WHERE id = ${event["eventId"] as string}`,
    ).rejects.toThrow(/append-only/);

    await expect(
      prisma.$executeRaw`DELETE FROM "Event" WHERE id = ${event["eventId"] as string}`,
    ).rejects.toThrow(/append-only/);

    // Explicit purge opt-in still works (retention path).
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL devchronos.allow_purge = on`;
      await tx.$executeRaw`DELETE FROM "Event" WHERE id = ${event["eventId"] as string}`;
    });
    expect(await prisma.event.count()).toBe(0);
  });

  it("assigns a monotonic seq for replay cursors", async () => {
    const events = [makeEvent(), makeEvent(), makeEvent()];
    await ingestEvents({ token, batch: { events } });
    const rows = await prisma.event.findMany({
      where: { id: { in: events.map((e) => e["eventId"] as string) } },
      orderBy: { seq: "asc" },
      select: { seq: true },
    });
    expect(rows).toHaveLength(3);
    const seqs = rows.map((r) => r.seq);
    expect(seqs[1]! > seqs[0]!).toBe(true);
    expect(seqs[2]! > seqs[1]!).toBe(true);
  });
});

describe("audit trail (AT-1.10)", () => {
  it("records workspace creation with actor and action", async () => {
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const pathMod = await import("node:path");
    const realDir = mkdtempSync(pathMod.join(tmpdir(), "devchronos-audit-"));
    const { createWorkspace } = await import("@/lib/workspaces");
    const result = await createWorkspace({
      ownerId: userId,
      actor: userId,
      name: "audited",
      rootPath: realDir,
      platform: "win32",
    });
    expect(result.ok).toBe(true);
    const audit = await prisma.auditLog.findFirst({
      where: { action: "workspace.created", target: result.ok ? result.workspace.id : "" },
    });
    expect(audit).not.toBeNull();
    expect(audit?.actor).toBe(userId);
    expect(audit?.actorKind).toBe("user");
    expect(audit?.result).toBe("success");
  });

  it("records pairing-code issuance", async () => {
    const { createPairingCode } = await import("@/lib/pairing");
    const { code } = await createPairingCode(workspaceId, userId);
    expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    const audit = await prisma.auditLog.findFirst({
      where: { action: "client.pairing_code_issued", workspaceId },
    });
    expect(audit).not.toBeNull();
  });

  it("stores only the hash of the pairing code", async () => {
    const { createPairingCode, exchangePairingCode } = await import("@/lib/pairing");
    const { code } = await createPairingCode(workspaceId, userId);
    const stored = await prisma.pairingCode.findFirst({ where: { workspaceId } });
    expect(stored?.codeHash).toBe(sha256Hex(code.replace(/-/g, "")));
    expect(JSON.stringify(stored)).not.toContain(code.replace(/-/g, ""));

    const result = await exchangePairingCode({
      code,
      kind: "bridge",
      displayName: "bridge-under-test",
    });
    expect(result.clientToken).toBeTruthy();
    const client = await prisma.pairedClient.findUnique({
      where: { clientId: result.clientId },
    });
    expect(client?.tokenHash).toBe(sha256Hex(result.clientToken));
    expect(JSON.stringify(client)).not.toContain(result.clientToken);
  });

  it("pairing code is single-use", async () => {
    const { createPairingCode, exchangePairingCode, PairingError } = await import(
      "@/lib/pairing"
    );
    const { code } = await createPairingCode(workspaceId, userId);
    await exchangePairingCode({ code, kind: "bridge", displayName: "first" });
    await expect(
      exchangePairingCode({ code, kind: "bridge", displayName: "second" }),
    ).rejects.toBeInstanceOf(PairingError);
  });

  it("records client revocation", async () => {
    const { revokeClient } = await import("@/lib/pairing");
    const client = await prisma.pairedClient.findFirstOrThrow({ where: { workspaceId } });
    expect(await revokeClient(workspaceId, client.id, userId)).toBe(true);
    const audit = await prisma.auditLog.findFirst({ where: { action: "client.revoked" } });
    expect(audit).not.toBeNull();
    expect(await revokeClient(workspaceId, client.id, userId)).toBe(false);
  });
});

// Keep Prisma type import used (createMany input type referenced indirectly).
export type { Prisma };
