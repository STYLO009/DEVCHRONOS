import { z } from "zod";
import { apiError, readJson } from "@/lib/api";
import { requireUser } from "@/lib/access";
import { createWorkspace, listWorkspaces } from "@/lib/workspaces";
import { clientIp } from "@/lib/rate-limit";

const createSchema = z.object({
  name: z.string().trim().min(1).max(128),
  rootPath: z.string().min(1).max(4096),
  platform: z
    .enum(["win32", "linux", "darwin"])
    .default(process.platform as "win32" | "linux" | "darwin"),
});

function serialize(workspace: {
  id: string;
  name: string;
  rootPath: string;
  platform: string;
  status: string;
  createdAt: Date;
}) {
  return {
    id: workspace.id,
    name: workspace.name,
    rootPath: workspace.rootPath,
    platform: workspace.platform,
    status: workspace.status,
    createdAt: workspace.createdAt.toISOString(),
  };
}

export async function GET(): Promise<Response> {
  const user = await requireUser();
  if (user instanceof Response) return user;
  const workspaces = await listWorkspaces(user.userId);
  return Response.json({ items: workspaces.map(serialize) });
}

export async function POST(request: Request): Promise<Response> {
  const user = await requireUser();
  if (user instanceof Response) return user;

  const body = await readJson(request, createSchema);
  if (!body.ok) return body.response;

  const result = await createWorkspace({
    ownerId: user.userId,
    actor: user.userId,
    name: body.data.name,
    rootPath: body.data.rootPath,
    platform: body.data.platform,
    ip: clientIp(request),
  });
  if (!result.ok) {
    return apiError(result.code, result.message, result.code === "conflict" ? 409 : 400);
  }
  return Response.json({ workspace: serialize(result.workspace) }, { status: 201 });
}
