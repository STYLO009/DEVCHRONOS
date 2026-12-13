/**
 * Shared REST API contract: consistent error shape, pagination, ingest results.
 * All /api/v1 endpoints in apps/web validate responses against these schemas.
 */
import { z } from "zod";

export const ApiErrorCode = z.enum([
  "unauthorized",
  "forbidden",
  "not_found",
  "validation_failed",
  "conflict",
  "unsupported_schema_version",
  "unsupported_event_type",
  "rate_limited",
  "approval_required",
  "workspace_boundary_violation",
  "internal",
]);
export type ApiErrorCode = z.infer<typeof ApiErrorCode>;

export const ApiError = z.object({
  error: z.object({
    code: ApiErrorCode,
    message: z.string().min(1),
    details: z
      .array(z.object({ path: z.string(), issue: z.string() }))
      .optional(),
    requestId: z.string().min(1),
    retryable: z.boolean(),
  }),
});
export type ApiError = z.infer<typeof ApiError>;

/** Cursor pagination (list endpoints). */
export const PageQuery = z.object({
  cursor: z.string().max(256).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type PageQuery = z.infer<typeof PageQuery>;

export function pageResponse<S extends z.ZodType>(item: S) {
  return z.object({
    items: z.array(item),
    nextCursor: z.string().max(256).nullish(),
  });
}

/** Result of POST /api/v1/events:ingest — idempotent by eventId. */
export const IngestResult = z.object({
  accepted: z.number().int().nonnegative(),
  duplicates: z.number().int().nonnegative(),
  rejected: z
    .array(
      z.object({
        eventId: z.string(),
        code: ApiErrorCode,
        message: z.string(),
      }),
    )
    .default([]),
});
export type IngestResult = z.infer<typeof IngestResult>;
