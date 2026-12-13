import { z } from "zod";
import { apiError, readJson } from "@/lib/api";
import { registerLimiter, clientIp } from "@/lib/rate-limit";
import { registerUser } from "@/lib/register";

const registerSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8).max(1024),
  name: z.string().max(128).optional(),
});

export async function POST(request: Request): Promise<Response> {
  const ip = clientIp(request);
  if (!registerLimiter.take(ip)) {
    return apiError("rate_limited", "too many attempts, try again later", 429);
  }

  const body = await readJson(request, registerSchema);
  if (!body.ok) return body.response;

  const result = await registerUser({ ...body.data, ip });
  if (!result.ok) {
    return apiError(result.code, result.message, result.code === "conflict" ? 409 : 400);
  }
  return Response.json({ userId: result.userId }, { status: 201 });
}
