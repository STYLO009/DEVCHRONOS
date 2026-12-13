/** Audit trail writes (docs/THREAT-MODEL.md — audit logging control). */
import { prisma } from "@/lib/prisma";
import type { ActorKind } from "@/generated/prisma/client";

export interface AuditEntry {
  workspaceId?: string | null;
  actor: string;
  actorKind: ActorKind;
  action: string;
  target?: string | null;
  argsHash?: string | null;
  result: string;
  ip?: string | null;
}

export async function recordAudit(entry: AuditEntry): Promise<void> {
  await prisma.auditLog.create({
    data: {
      workspaceId: entry.workspaceId ?? null,
      actor: entry.actor,
      actorKind: entry.actorKind,
      action: entry.action,
      target: entry.target ?? null,
      argsHash: entry.argsHash ?? null,
      result: entry.result,
      ip: entry.ip ?? null,
    },
  });
}
