import { apiError } from "@/lib/api";
import { requireOwnedWorkspace, requireUser } from "@/lib/access";
import { revokeClient } from "@/lib/pairing";

/** Revokes a paired client immediately (subsequent token use → 401). */
export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string; clientId: string }> },
): Promise<Response> {
  const user = await requireUser();
  if (user instanceof Response) return user;
  const { id, clientId } = await params;

  const workspace = await requireOwnedWorkspace(id, user.userId);
  if (workspace instanceof Response) return workspace;

  const revoked = await revokeClient(workspace.id, clientId, user.userId);
  if (!revoked) return apiError("not_found", "client not found or already revoked", 404);
  return Response.json({ revoked: true });
}
