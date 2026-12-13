/** User registration (credentials). */
import { prisma } from "@/lib/prisma";
import { hashPassword } from "@/lib/password";
import { recordAudit } from "@/lib/audit";

export type RegisterResult =
  | { ok: true; userId: string }
  | { ok: false; code: "validation_failed" | "conflict"; message: string };

export async function registerUser(input: {
  email: string;
  password: string;
  name?: string;
  ip?: string;
}): Promise<RegisterResult> {
  const email = input.email.trim().toLowerCase();
  if (input.password.length < 8) {
    return { ok: false, code: "validation_failed", message: "password must be at least 8 characters" };
  }

  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    return { ok: false, code: "conflict", message: "an account with this email already exists" };
  }

  const passwordHash = await hashPassword(input.password);
  let user;
  try {
    user = await prisma.user.create({
      data: { email, passwordHash, name: input.name?.trim() || null },
    });
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error as { code?: string }).code === "P2002"
    ) {
      return { ok: false, code: "conflict", message: "an account with this email already exists" };
    }
    throw error;
  }

  await recordAudit({
    actor: user.id,
    actorKind: "user",
    action: "user.registered",
    target: user.id,
    result: "success",
    ip: input.ip ?? null,
  });

  return { ok: true, userId: user.id };
}
