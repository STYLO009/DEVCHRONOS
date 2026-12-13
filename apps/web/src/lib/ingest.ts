/**
 * Event ingestion — the only write path into the append-only journal.
 *
 * Guarantees:
 *  - bearer-token auth against PairedClient (revoked tokens rejected);
 *  - full contract validation via @devchronos/protocol (envelope + payload);
 *  - workspace isolation: events must target the client's workspace;
 *  - server-side redaction pass before persistence (defense in depth);
 *  - idempotency: duplicate eventIds are counted, never re-inserted.
 */
import { EventBatch, parseEvent } from "@devchronos/protocol";
import { prisma } from "@/lib/prisma";
import { sha256Hex } from "@/lib/tokens";
import { redactPayload } from "@/lib/redaction";
import type { Prisma } from "@/generated/prisma/client";

export interface IngestInput {
  token: string;
  batch: unknown;
  ip?: string;
}

export interface IngestRejection {
  eventId: string;
  code: "validation_failed" | "forbidden";
  message: string;
}

export type IngestOutcome =
  | { ok: true; accepted: number; duplicates: number; rejected: IngestRejection[] }
  | { ok: false; error: "unauthorized" | "validation_failed"; message: string; details?: unknown };

export async function ingestEvents(input: IngestInput): Promise<IngestOutcome> {
  const client = await prisma.pairedClient.findFirst({
    where: { tokenHash: sha256Hex(input.token), revokedAt: null },
  });
  if (!client) {
    return { ok: false, error: "unauthorized", message: "invalid or revoked client token" };
  }

  const batch = EventBatch.safeParse(input.batch);
  if (!batch.success) {
    return {
      ok: false,
      error: "validation_failed",
      message: "event batch failed validation",
      details: batch.error.issues.map((i) => ({
        path: i.path.map(String).join("."),
        issue: i.message,
      })),
    };
  }

  const rejected: IngestRejection[] = [];
  const rows: Prisma.EventCreateManyInput[] = [];
  const seen = new Set<string>();
  const sessionIds = new Set<string>();

  for (const raw of batch.data.events) {
    let event;
    try {
      event = parseEvent(raw);
    } catch (error) {
      rejected.push({
        eventId: typeof raw?.["eventId"] === "string" ? (raw["eventId"] as string) : "unknown",
        code: "validation_failed",
        message: error instanceof Error ? error.message.slice(0, 500) : "invalid event",
      });
      continue;
    }

    if (event.workspaceId !== client.workspaceId) {
      rejected.push({
        eventId: event.eventId,
        code: "forbidden",
        message: "event workspace does not match client workspace",
      });
      continue;
    }
    if (seen.has(event.eventId)) continue; // in-batch duplicate → count as duplicate below
    seen.add(event.eventId);
    if (event.sessionId) sessionIds.add(event.sessionId);

    const redaction = redactPayload(event.payload);
    rows.push({
      id: event.eventId,
      workspaceId: event.workspaceId,
      sessionId: event.sessionId ?? null,
      ts: new Date(event.ts),
      source: event.source,
      type: event.type,
      correlationId: event.correlationId,
      schemaVersion: event.schemaVersion,
      payload: redaction.value as Prisma.InputJsonValue,
      originClient: client.clientId,
      redacted: Boolean(event.meta?.redacted) || redaction.redacted,
    });
  }

  // Session isolation: referenced sessions must exist in this workspace.
  if (sessionIds.size > 0) {
    const sessions = await prisma.devSession.findMany({
      where: { id: { in: [...sessionIds] }, workspaceId: client.workspaceId },
      select: { id: true },
    });
    const valid = new Set(sessions.map((s) => s.id));
    for (let i = rows.length - 1; i >= 0; i--) {
      const row = rows[i]!;
      if (row.sessionId && !valid.has(row.sessionId)) {
        rows.splice(i, 1);
        rejected.push({
          eventId: row.id,
          code: "forbidden",
          message: "session does not belong to this workspace",
        });
      }
    }
  }

  let accepted = 0;
  if (rows.length > 0) {
    const result = await prisma.event.createMany({ data: rows, skipDuplicates: true });
    accepted = result.count;
  }
  const duplicates = seen.size - accepted;

  void prisma.pairedClient
    .update({ where: { id: client.id }, data: { lastSeenAt: new Date() } })
    .catch(() => undefined);

  return { ok: true, accepted, duplicates: Math.max(0, duplicates), rejected };
}
