/** Workspace service — business logic kept out of route handlers for testability. */
import { prisma } from "@/lib/prisma";
import { validateWorkspaceRoot } from "@/lib/workspace-paths";
import { recordAudit } from "@/lib/audit";
import type { Workspace } from "@/generated/prisma/client";

export type CreateWorkspaceResult =
  | { ok: true; workspace: Workspace }
  | { ok: false; code: "validation_failed" | "conflict"; message: string };

export interface CreateWorkspaceInput {
  ownerId: string;
  actor: string;
  name: string;
  rootPath: string;
  platform: string;
  ip?: string;
}

export async function createWorkspace(input: CreateWorkspaceInput): Promise<CreateWorkspaceResult> {
  const root = validateWorkspaceRoot(input.rootPath);
  if (!root.ok) {
    return { ok: false, code: "validation_failed", message: root.reason };
  }

  let workspace: Workspace;
  try {
    workspace = await prisma.workspace.create({
      data: {
        name: input.name.trim(),
        rootPath: root.rootPath,
        rootPathHash: root.rootPathHash,
        platform: input.platform,
        ownerId: input.ownerId,
      },
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      return {
        ok: false,
        code: "conflict",
        message: "a workspace for this root path already exists",
      };
    }
    throw error;
  }

  await recordAudit({
    workspaceId: workspace.id,
    actor: input.actor,
    actorKind: "user",
    action: "workspace.created",
    target: workspace.id,
    result: "success",
    ip: input.ip,
  });

  return { ok: true, workspace };
}

export async function listWorkspaces(ownerId: string): Promise<Workspace[]> {
  return prisma.workspace.findMany({
    where: { ownerId, status: "active" },
    orderBy: { createdAt: "desc" },
  });
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: string }).code === "P2002"
  );
}
