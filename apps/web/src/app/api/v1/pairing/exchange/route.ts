import { z } from "zod";
import { apiError, readJson } from "@/lib/api";
import { pairingExchangeLimiter, clientIp } from "@/lib/rate-limit";
import { exchangePairingCode, PairingError } from "@/lib/pairing";

const exchangeSchema = z.object({
  code: z.string().min(6).max(32),
  kind: z.enum(["bridge", "vscode", "chrome", "cli", "desktop"]),
  displayName: z.string().min(1).max(128),
});

/**
 * Exchanges a one-time pairing code for a client token.
 *
 * This endpoint is authenticated BY the pairing code itself: the code is
 * single-use, short-lived, attempt-bounded, and only obtainable from the
 * authenticated web UI. Replays fail (usedAt is consumed atomically).
 */
export async function POST(request: Request): Promise<Response> {
  const ip = clientIp(request);
  if (!pairingExchangeLimiter.take(ip)) {
    return apiError("rate_limited", "too many pairing attempts, try again later", 429);
  }

  const body = await readJson(request, exchangeSchema);
  if (!body.ok) return body.response;

  try {
    const result = await exchangePairingCode({ ...body.data, ip });
    return Response.json(result, { status: 201 });
  } catch (error) {
    if (error instanceof PairingError) {
      const status: Record<string, number> = {
        not_found: 404,
        expired: 410,
        already_used: 409,
        too_many_attempts: 429,
      };
      return apiError(
        error.code === "not_found" ? "not_found" : error.code === "too_many_attempts" ? "rate_limited" : "conflict",
        error.message,
        status[error.code] ?? 400,
      );
    }
    throw error;
  }
}
