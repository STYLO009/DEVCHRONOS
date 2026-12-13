import { requireOwnedWorkspace, requireUser } from "@/lib/access";
import { prisma } from "@/lib/prisma";

/** Lists paired clients for a workspace (token hashes are never exposed). */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const user = await requireUser();
  if (user instanceof Response) return user;
  const { id } = await params;

  const workspace = await requireOwnedWorkspace(id, user.userId);
  if (workspace instanceof Response) return workspace;

  const clients = await prisma.pairedClient.findMany({
    where: { workspaceId: workspace.id },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      clientId: true,
      kind: true,
      displayName: true,
      scopes: true,
      createdAt: true,
      lastSeenAt: true,
      revokedAt: true,
    },
  });

  return Response.json({
    items: clients.map((c) => ({
      ...c,
      createdAt: c.createdAt.toISOString(),
      lastSeenAt: c.lastSeenAt?.toISOString() ?? null,
      revokedAt: c.revokedAt?.toISOString() ?? null,
    })),
  });
}
