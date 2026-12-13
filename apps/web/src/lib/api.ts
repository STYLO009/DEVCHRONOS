/** Consistent REST error handling for /api/v1 (docs/EVENT-PROTOCOL.md §5). */
import type { ApiErrorCode } from "@devchronos/protocol";
import type { z } from "zod";

export function apiError(
  code: ApiErrorCode,
  message: string,
  status: number,
  details?: Array<{ path: string; issue: string }>,
): Response {
  return Response.json(
    {
      error: {
        code,
        message,
        ...(details ? { details } : {}),
        requestId: crypto.randomUUID(),
        retryable: status === 429 || status >= 500,
      },
    },
    { status },
  );
}

export function zodDetails(error: z.ZodError): Array<{ path: string; issue: string }> {
  return error.issues.map((i) => ({
    path: i.path.map(String).join("."),
    issue: i.message,
  }));
}

/** Parse a JSON body against a schema, returning either data or an error Response. */
export async function readJson<S extends z.ZodType>(
  request: Request,
  schema: S,
): Promise<{ ok: true; data: z.output<S> } | { ok: false; response: Response }> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return { ok: false, response: apiError("validation_failed", "request body must be JSON", 400) };
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return {
      ok: false,
      response: apiError(
        "validation_failed",
        "request validation failed",
        400,
        zodDetails(parsed.error),
      ),
    };
  }
  return { ok: true, data: parsed.data };
}
