"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardTitle, CardDescription } from "@/components/ui/card";
import { ApiRequestError, apiPost } from "@/lib/client-api";

export function CreateWorkspaceForm() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [rootPath, setRootPath] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await apiPost<{ workspace: { id: string } }>("/api/v1/workspaces", {
        name,
        rootPath,
      });
      router.push(`/workspaces/${result.workspace.id}`);
      router.refresh();
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : "Could not create workspace.");
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardTitle>New workspace</CardTitle>
      <CardDescription>
        Point DevChronos at an existing project directory on this machine.
      </CardDescription>
      <form onSubmit={onSubmit} className="mt-4 space-y-4">
        <div>
          <Label htmlFor="ws-name">Name</Label>
          <Input
            id="ws-name"
            required
            maxLength={128}
            placeholder="my-project"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div>
          <Label htmlFor="ws-root">Root path (absolute)</Label>
          <Input
            id="ws-root"
            required
            placeholder="C:\DEVCHRONOS\my-project"
            value={rootPath}
            onChange={(e) => setRootPath(e.target.value)}
          />
        </div>
        {error ? (
          <p className="text-sm" style={{ color: "var(--danger)" }} role="alert">
            {error}
          </p>
        ) : null}
        <Button type="submit" disabled={busy}>
          {busy ? "Creating…" : "Create workspace"}
        </Button>
      </form>
    </Card>
  );
}
