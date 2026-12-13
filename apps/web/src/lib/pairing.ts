/**
 * Pairing flow: the developer creates a one-time code in the authenticated web UI;
 * the local bridge exchanges it for a workspace-scoped client token.
 *
 * Security properties (docs/THREAT-MODEL.md B1, EVENT-PROTOCOL §6):
 *  - only the SHA-256 of the code is stored; single use; 10-minute expiry;
 *  - bounded attempts per code (brute-force resistance);
 *  - the returned client token is shown exactly once (hash stored);
 *  - scopes are assigned by client kind — never requested by the client.
 */
import { prisma } from "@/lib/prisma";
import { generatePairingCode, normalizePairingCode, randomToken, sha256Hex } from "@/lib/tokens";
import { recordAudit } from "@/lib/audit";
import type { ClientKind } from "@/generated/prisma/client";

export const PAIRING_CODE_TTL_MS = 10 * 60 * 1000;
export const PAIRING_MAX_ATTEMPTS = 5;

const SCOPES_BY_KIND: Record<ClientKind, string[]> = {
  bridge: ["events:write", "context:read", "checkpoints:write"],
  vscode: ["events:write", "context:read"],
  chrome: ["events:write", "context:read"],
  cli: ["events:write", "context:read"],
  web: ["context:read"],
  desktop: ["events:write", "context:read"],
};

export class PairingError extends Error {
  constructor(
    readonly code: "not_found" | "expired" | "already_used" | "too_many_attempts",
    message: string,
  ) {
    super(message);
  }
}

export async function createPairingCode(
  workspaceId: string,
  actor: string,
): Promise<{ code: string; expiresAt: Date }> {
  const { code, normalized } = generatePairingCode();
  const expiresAt = new Date(Date.now() + PAIRING_CODE_TTL_MS);
  await prisma.pairingCode.create({
    data: {
      codeHash: sha256Hex(normalized),
      workspaceId,
      expiresAt,
    },
  });
  await recordAudit({
    workspaceId,
    actor,
    actorKind: "user",
    action: "client.pairing_code_issued",
    result: "success",
  });
  return { code, expiresAt };
}

export interface ExchangeResult {
  workspaceId: string;
  workspaceRoot: string;
  clientId: string;
  clientToken: string;
  scopes: string[];
  expiresAt: Date;
}

export async function exchangePairingCode(input: {
  code: string;
  kind: ClientKind;
  displayName: string;
  ip?: string;
}): Promise<ExchangeResult> {
  const codeHash = sha256Hex(normalizePairingCode(input.code));
  const record = await prisma.pairingCode.findUnique({ where: { codeHash } });
  if (!record) throw new PairingError("not_found", "pairing code is not valid");

  if (record.attempts >= PAIRING_MAX_ATTEMPTS) {
    throw new PairingError("too_many_attempts", "pairing code has too many attempts");
  }
  if (record.usedAt) throw new PairingError("already_used", "pairing code has already been used");
  if (record.expiresAt.getTime() < Date.now()) {
    throw new PairingError("expired", "pairing code has expired");
  }

  // Consume atomically: a second concurrent exchange must lose.
  const consumed = await prisma.pairingCode.updateMany({
    where: { id: record.id, usedAt: null, attempts: { lt: PAIRING_MAX_ATTEMPTS } },
    data: { usedAt: new Date() },
  });
  if (consumed.count !== 1) {
    throw new PairingError("already_used", "pairing code has already been used");
  }

  const workspace = await prisma.workspace.findUnique({ where: { id: record.workspaceId } });
  if (!workspace) throw new PairingError("not_found", "workspace no longer exists");

  const clientToken = randomToken(32);
  const clientId = `client_${randomToken(8)}`;
  const scopes = SCOPES_BY_KIND[input.kind];

  await prisma.pairedClient.create({
    data: {
      clientId,
      workspaceId: workspace.id,
      kind: input.kind,
      displayName: input.displayName.slice(0, 128),
      tokenHash: sha256Hex(clientToken),
      scopes,
    },
  });

  await recordAudit({
    workspaceId: workspace.id,
    actor: clientId,
    actorKind: "client",
    action: "client.paired",
    target: clientId,
    result: "success",
    ip: input.ip ?? null,
  });

  return {
    workspaceId: workspace.id,
    workspaceRoot: workspace.rootPath,
    clientId,
    clientToken,
    scopes,
    expiresAt: record.expiresAt,
  };
}

export async function revokeClient(
  workspaceId: string,
  clientId: string,
  actor: string,
): Promise<boolean> {
  const updated = await prisma.pairedClient.updateMany({
    where: { id: clientId, workspaceId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  if (updated.count === 1) {
    await recordAudit({
      workspaceId,
      actor,
      actorKind: "user",
      action: "client.revoked",
      target: clientId,
      result: "success",
    });
    return true;
  }
  return false;
}
