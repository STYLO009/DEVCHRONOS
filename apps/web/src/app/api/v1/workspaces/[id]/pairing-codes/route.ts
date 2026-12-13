import { requireOwnedWorkspace, requireUser } from "@/lib/access";
import { createPairingCode } from "@/lib/pairing";

/** Issues a one-time pairing code (shown once, 10-minute expiry). */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const user = await requireUser();
  if (user instanceof Response) return user;
  const { id } = await params;

  const workspace = await requireOwnedWorkspace(id, user.userId);
  if (workspace instanceof Response) return workspace;

  const { code, expiresAt } = await createPairingCode(workspace.id, user.userId);
  return Response.json({ code, expiresAt: expiresAt.toISOString() }, { status: 201 });
}
