import { prisma } from "@/lib/prisma";

/** Integration health: liveness + database reachability. */
export async function GET(): Promise<Response> {
  let database: "ok" | "error";
  try {
    await prisma.$queryRaw`SELECT 1`;
    database = "ok";
  } catch {
    database = "error";
  }
  const healthy = database === "ok";
  return Response.json(
    { status: healthy ? "ok" : "degraded", database, ts: new Date().toISOString() },
    { status: healthy ? 200 : 503 },
  );
}
