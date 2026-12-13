import Link from "next/link";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { listWorkspaces } from "@/lib/workspaces";
import { Card, CardTitle, CardDescription } from "@/components/ui/card";
import { CreateWorkspaceForm } from "@/components/create-workspace-form";

export default async function WorkspacesPage() {
  const session = await auth();
  if (!session?.user) redirect("/login");

  const workspaces = await listWorkspaces(session.user.id);

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-xl font-semibold">Workspaces</h1>
        <p className="text-sm muted">
          Signed in as {session.user.email}
        </p>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-4">
          {workspaces.length === 0 ? (
            <Card>
              <CardTitle>No workspaces yet</CardTitle>
              <CardDescription>
                Create your first workspace to start capturing development events.
              </CardDescription>
            </Card>
          ) : (
            workspaces.map((ws) => (
              <Link key={ws.id} href={`/workspaces/${ws.id}`} className="block">
                <Card className="transition-opacity hover:opacity-90">
                  <CardTitle>{ws.name}</CardTitle>
                  <CardDescription className="truncate font-mono text-xs">
                    {ws.rootPath}
                  </CardDescription>
                  <p className="mt-2 text-xs muted">
                    {ws.platform} · created {ws.createdAt.toISOString().slice(0, 10)}
                  </p>
                </Card>
              </Link>
            ))
          )}
        </div>
        <CreateWorkspaceForm />
      </div>
    </div>
  );
}
