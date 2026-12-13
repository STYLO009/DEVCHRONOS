"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardTitle, CardDescription } from "@/components/ui/card";
import { ApiRequestError, apiDelete, apiGet } from "@/lib/client-api";

export interface ClientDto {
  id: string;
  clientId: string;
  kind: string;
  displayName: string;
  scopes: string[];
  createdAt: string;
  lastSeenAt: string | null;
  revokedAt: string | null;
}

export function ClientsList({
  workspaceId,
  initial,
}: {
  workspaceId: string;
  initial: ClientDto[];
}) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ["clients", workspaceId],
    queryFn: () => apiGet<{ items: ClientDto[] }>(`/api/v1/workspaces/${workspaceId}/clients`),
    initialData: { items: initial },
  });

  const revoke = useMutation({
    mutationFn: (clientId: string) =>
      apiDelete(`/api/v1/workspaces/${workspaceId}/clients/${clientId}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["clients", workspaceId] }),
  });

  const items = query.data?.items ?? [];

  return (
    <Card>
      <CardTitle>Paired clients</CardTitle>
      <CardDescription>Tokens are stored hashed; revoking takes effect immediately.</CardDescription>
      {items.length === 0 ? (
        <p className="mt-4 text-sm muted">No clients paired yet.</p>
      ) : (
        <ul className="mt-4 divide-y" style={{ borderColor: "var(--border)" }}>
          {items.map((client) => (
            <li
              key={client.id}
              className="flex items-center justify-between gap-4 py-3 text-sm"
              style={{ borderColor: "var(--border)" }}
            >
              <div>
                <p className="font-medium">
                  {client.displayName}{" "}
                  <span className="muted">({client.kind})</span>
                  {client.revokedAt ? (
                    <span className="ml-2 text-xs" style={{ color: "var(--danger)" }}>
                      revoked
                    </span>
                  ) : null}
                </p>
                <p className="text-xs muted font-mono">{client.clientId}</p>
                <p className="text-xs muted">
                  {client.scopes.join(", ")}
                  {client.lastSeenAt ? ` · last seen ${client.lastSeenAt.slice(0, 19).replace("T", " ")}` : " · never seen"}
                </p>
              </div>
              {!client.revokedAt ? (
                <Button
                  variant="secondary"
                  onClick={() => revoke.mutate(client.clientId)}
                  disabled={revoke.isPending}
                >
                  Revoke
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {revoke.isError ? (
        <p className="mt-3 text-sm" style={{ color: "var(--danger)" }}>
          {revoke.error instanceof ApiRequestError ? revoke.error.message : "Revoke failed."}
        </p>
      ) : null}
    </Card>
  );
}
