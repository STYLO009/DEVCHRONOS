import { apiError } from "@/lib/api";
import { requireOwnedWorkspace, requireUser } from "@/lib/access";
import { prisma } from "@/lib/prisma";

/**
 * Cursor-paginated journal read. Cursor = last `seq` (stringified BigInt).
 * Ordered by seq ascending so a resumed reader never skips or repeats events.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const user = await requireUser();
  if (user instanceof Response) return user;
  const { id } = await params;

  const workspace = await requireOwnedWorkspace(id, user.userId);
  if (workspace instanceof Response) return workspace;

  const url = new URL(request.url);
  const limitRaw = Number(url.searchParams.get("limit") ?? "50");
  const limit = Number.isInteger(limitRaw) ? Math.min(Math.max(limitRaw, 1), 200) : 50;
  const cursorRaw = url.searchParams.get("cursor");
  let afterSeq: bigint | undefined;
  if (cursorRaw !== null) {
    try {
      afterSeq = BigInt(cursorRaw);
    } catch {
      return apiError("validation_failed", "cursor must be a sequence number", 400);
    }
  }

  const events = await prisma.event.findMany({
    where: {
      workspaceId: workspace.id,
      ...(afterSeq !== undefined ? { seq: { gt: afterSeq } } : {}),
    },
    orderBy: { seq: "asc" },
    take: limit + 1,
  });

  const hasMore = events.length > limit;
  const page = hasMore ? events.slice(0, limit) : events;
  const last = page[page.length - 1];

  return Response.json({
    items: page.map((e) => ({
      id: e.id,
      seq: e.seq.toString(),
      ts: e.ts.toISOString(),
      receivedAt: e.receivedAt.toISOString(),
      source: e.source,
      type: e.type,
      sessionId: e.sessionId,
      correlationId: e.correlationId,
      schemaVersion: e.schemaVersion,
      payload: e.payload,
      redacted: e.redacted,
    })),
    nextCursor: hasMore && last ? last.seq.toString() : null,
  });
}
