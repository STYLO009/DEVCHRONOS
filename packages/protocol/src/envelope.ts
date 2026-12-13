/**
 * Event envelope — the single shape every DevChronos event takes across all
 * boundaries (extension → bridge → API → journal → AI).
 *
 * Source of truth: this file (zod). JSON Schema and Python models are generated
 * from it (`bun run gen`); drift fails `bun run check` / CI. Human reference:
 * docs/EVENT-PROTOCOL.md.
 */
import { z } from "zod";

export const EVENT_SCHEMA_VERSION = 1 as const;

/** Producers of events. Kept explicit — no free-form strings at trust boundaries. */
export const EventSource = z.enum([
  "vscode",
  "chrome",
  "cli",
  "bridge",
  "web",
  "ai-engine",
]);
export type EventSource = z.infer<typeof EventSource>;

/** Namespaced event types: `<domain>.<action>`. Must be registered in src/payloads.ts. */
export const EVENT_TYPES = [
  "workspace.registered",
  "workspace.updated",
  "session.started",
  "session.ended",
  "client.paired",
  "client.revoked",
  "file.modified",
  "git.staged",
  "git.commit",
  "git.conflict",
  "git.branch_changed",
  "command.started",
  "command.ok",
  "command.failed",
  "build.failed",
  "runtime.error",
  "port.in_use",
  "dependency.changed",
  "config.changed",
  "system.heartbeat",
  "system.error",
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export const EventTypeSchema = z.enum(EVENT_TYPES);

export const EventMeta = z.object({
  /** True when the redaction pipeline ran on this payload (always true for producers). */
  redacted: z.boolean(),
  /** Producer-side sequence per (session, source) for gap detection. */
  seq: z.number().int().nonnegative().optional(),
  /** Payload hit the size cap and was truncated by the bridge. */
  truncated: z.boolean().default(false),
});
export type EventMeta = z.infer<typeof EventMeta>;

export const EventEnvelope = z.object({
  /** UUIDv4 — doubles as the idempotency key. */
  eventId: z.uuid(),
  workspaceId: z.string().min(1).max(128),
  sessionId: z.string().min(1).max(128).nullish(),
  /** Producer clock, UTC ISO-8601. */
  ts: z.iso.datetime({ offset: true }),
  source: EventSource,
  type: EventTypeSchema,
  /** Groups all events of one investigation thread. */
  correlationId: z.string().min(1).max(128),
  schemaVersion: z.literal(EVENT_SCHEMA_VERSION),
  payload: z.record(z.string(), z.unknown()),
  meta: EventMeta.optional(),
});

export type EventEnvelope = z.infer<typeof EventEnvelope>;

/** Parse only the envelope (payload validated separately by src/payloads.ts). */
export function parseEnvelope(input: unknown): EventEnvelope {
  return EventEnvelope.parse(input);
}

/** A fully validated event: envelope + type-specific payload. */
export type EventOf<T extends EventType> = Omit<EventEnvelope, "type" | "payload"> & {
  type: T;
  payload: unknown;
};

/** Batch accepted by ingest endpoints. */
export const EventBatch = z.object({
  events: z.array(EventEnvelope).min(1).max(100),
});
export type EventBatch = z.infer<typeof EventBatch>;
