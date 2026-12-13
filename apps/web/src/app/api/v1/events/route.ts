import { apiError } from "@/lib/api";
import { ingestLimiter, clientIp } from "@/lib/rate-limit";
import { ingestEvents } from "@/lib/ingest";

/**
 * Journal write path for paired clients (bridge). Idempotent by eventId.
 * Bearer token → PairedClient; workspace isolation enforced in lib/ingest.
 */
export async function POST(request: Request): Promise<Response> {
  const ip = clientIp(request);
  if (!ingestLimiter.take(ip)) {
    return apiError("rate_limited", "ingest rate limit exceeded", 429);
  }

  const auth = request.headers.get("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!token) {
    return apiError("unauthorized", "missing bearer token", 401);
  }

  let batch: unknown;
  try {
    batch = await request.json();
  } catch {
    return apiError("validation_failed", "request body must be JSON", 400);
  }

  const result = await ingestEvents({ token, batch, ip });
  if (!result.ok) {
    return apiError(
      result.error,
      result.message,
      result.error === "unauthorized" ? 401 : 400,
      Array.isArray(result.details) ? result.details : undefined,
    );
  }
  return Response.json({
    accepted: result.accepted,
    duplicates: result.duplicates,
    rejected: result.rejected,
  });
}
