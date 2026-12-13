/** Authentication and workspace-access helpers for route handlers. */
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { apiError } from "@/lib/api";
import type { Workspace } from "@/generated/prisma/client";

export interface AuthedUser {
  userId: string;
  email: string;
}

/** Requires a valid session; returns the user or a 401 Response. */
export async function requireUser(): Promise<AuthedUser | Response> {
  const session = await auth();
  const userId = session?.user?.id;
  const email = session?.user?.email;
  if (!userId || !email) {
    return apiError("unauthorized", "authentication required", 401);
  }
  return { userId, email };
}

/** Loads a workspace the user owns; 404 for unknown, 403 for foreign workspaces. */
export async function requireOwnedWorkspace(
  workspaceId: string,
  userId: string,
): Promise<Workspace | Response> {
  const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId } });
  if (!workspace) {
    return apiError("not_found", "workspace not found", 404);
  }
  if (workspace.ownerId !== userId) {
    return apiError("forbidden", "workspace not accessible", 403);
  }
  return workspace;
}
