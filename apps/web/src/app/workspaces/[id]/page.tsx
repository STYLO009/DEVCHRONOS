import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { PairingPanel } from "@/components/pairing-panel";
import { ClientsList, type ClientDto } from "@/components/clients-list";
import { Card, CardTitle, CardDescription } from "@/components/ui/card";

export default async function WorkspaceDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const session = await auth();
  if (!session?.user) redirect("/login");
  const { id } = await params;

  const workspace = await prisma.workspace.findUnique({ where: { id } });
  if (!workspace || workspace.ownerId !== session.user.id) notFound();

  const [clients, events] = await Promise.all([
    prisma.pairedClient.findMany({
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
    }),
    prisma.event.findMany({
      where: { workspaceId: workspace.id },
      orderBy: { seq: "desc" },
      take: 50,
    }),
  ]);

  const clientDtos: ClientDto[] = clients.map((c) => ({
    id: c.id,
    clientId: c.clientId,
    kind: c.kind,
    displayName: c.displayName,
    scopes: c.scopes as string[],
    createdAt: c.createdAt.toISOString(),
    lastSeenAt: c.lastSeenAt?.toISOString() ?? null,
    revokedAt: c.revokedAt?.toISOString() ?? null,
  }));

  return (
    <div className="space-y-8">
      <div>
        <Link href="/workspaces" className="text-sm muted hover:underline">
          ← Workspaces
        </Link>
        <h1 className="mt-2 text-xl font-semibold">{workspace.name}</h1>
        <p className="font-mono text-sm muted">{workspace.rootPath}</p>
        <p className="text-xs muted">
          {workspace.platform} · {workspace.status} · created{" "}
          {workspace.createdAt.toISOString().slice(0, 10)}
        </p>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <PairingPanel workspaceId={workspace.id} />
        <ClientsList workspaceId={workspace.id} initial={clientDtos} />
      </div>

      <Card>
        <CardTitle>Recent activity</CardTitle>
        <CardDescription>
          Last 50 journal events (append-only, sanitized before persistence).
        </CardDescription>
        {events.length === 0 ? (
          <p className="mt-4 text-sm muted">
            No events yet — pair the local bridge and capture a session.
          </p>
        ) : (
          <ul className="mt-4 space-y-2">
            {events.map((event) => (
              <li key={event.id} className="flex items-baseline gap-3 text-sm">
                <span className="font-mono text-xs muted whitespace-nowrap">
                  {event.ts.toISOString().slice(11, 19)}
                </span>
                <span className="font-mono text-xs" style={{ color: "var(--accent)" }}>
                  {event.type}
                </span>
                <span className="text-xs muted truncate">
                  {event.source}
                  {event.redacted ? " · redacted" : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
