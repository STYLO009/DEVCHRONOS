/**
 * Shared environment validation helpers.
 *
 * Every process (web, bridge, ai-engine wrapper scripts) validates its environment
 * at startup with an explicit schema — no silent defaults for security-relevant
 * values, no reading of `process.env` scattered across application code.
 */
import { z } from "zod";

/** Loopback hosts are the only allowed bind address for local services. */
export const LoopbackHost = z
  .string()
  .refine(
    (v) => v === "127.0.0.1" || v === "localhost" || v === "::1",
    "local services must bind to loopback only",
  );

/** Absolute existing-looking path; real filesystem checks happen in the bridge. */
export const AbsolutePath = z
  .string()
  .min(1)
  .refine((p) => p.startsWith("/") || /^[A-Za-z]:[\\/]/.test(p), "expected an absolute path");

export function parseEnv<S extends z.ZodRawShape>(
  shape: S,
  env: NodeJS.ProcessEnv = process.env,
): z.ZodObject<S> {
  const schema = z.object(shape);
  const result = schema.safeParse(env);
  if (!result.success) {
    const details = result.error.issues
      .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("; ");
    throw new Error(`Invalid environment: ${details}`);
  }
  return result.data as z.ZodObject<S>;
}

/** Port on loopback; validated as integer in range. */
export const LoopbackPort = z.coerce.number().int().min(1).max(65535);
