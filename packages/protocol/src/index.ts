/**
 * @devchronos/protocol — shared event and API contracts (single source of truth).
 *
 * zod schemas here are the canonical definitions; JSON Schema files under
 * `schemas/` and Python models under `py/` are generated from them
 * (`bun run gen`). Never edit generated files by hand.
 */
export * from "./envelope";
export * from "./payloads";
export * from "./api";

import { parseEnvelope, type EventEnvelope, type EventType, EVENT_TYPES } from "./envelope";
import { payloadRegistry } from "./payloads";

/**
 * Fully validate an event: envelope + type-specific payload.
 * Throws zod ValidationError on any mismatch (callers convert to validation_failed).
 */
export function parseEvent(input: unknown): EventEnvelope & { payload: unknown } {
  const envelope = parseEnvelope(input);
  const schema = payloadRegistry[envelope.type];
  const payload = schema.parse(envelope.payload);
  return { ...envelope, payload } as EventEnvelope & { payload: unknown };
}

/** Typed variant: validate an event and narrow payload to a known type. */
export function parseEventAs<T extends EventType>(
  input: unknown,
  type: T,
): EventEnvelope & { type: T; payload: unknown } {
  const event = parseEvent(input);
  if (event.type !== type) {
    throw new Error(`expected event type ${type}, got ${event.type}`);
  }
  return event as EventEnvelope & { type: T; payload: unknown };
}

/** True when the event type is registered (used by ingest pre-checks). */
export function isKnownEventType(type: string): type is EventType {
  return (EVENT_TYPES as readonly string[]).includes(type);
}
