"use client";

import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardTitle, CardDescription } from "@/components/ui/card";
import { ApiRequestError, apiPost } from "@/lib/client-api";

interface PairingResponse {
  code: string;
  expiresAt: string;
}

/** Generates a one-time pairing code and displays it exactly once. */
export function PairingPanel({ workspaceId }: { workspaceId: string }) {
  const [issued, setIssued] = useState<PairingResponse | null>(null);
  const [copied, setCopied] = useState(false);

  const mutation = useMutation({
    mutationFn: () =>
      apiPost<PairingResponse>(`/api/v1/workspaces/${workspaceId}/pairing-codes`, {}),
    onSuccess: (data) => setIssued(data),
  });

  async function copy() {
    if (!issued) return;
    await navigator.clipboard.writeText(issued.code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  return (
    <Card>
      <CardTitle>Pair a local client</CardTitle>
      <CardDescription>
        Generate a one-time code, then run <code>chronos pair</code> or start the local bridge.
        The code expires in 10 minutes and can be used once.
      </CardDescription>

      {issued ? (
        <div className="mt-4 space-y-3">
          <div className="flex items-center gap-3">
            <code
              className="rounded-lg border px-4 py-2 font-mono text-lg tracking-widest"
              style={{ borderColor: "var(--border)", background: "var(--surface-strong)" }}
            >
              {issued.code}
            </code>
            <Button variant="secondary" onClick={copy}>
              {copied ? "Copied" : "Copy"}
            </Button>
          </div>
          <p className="text-xs" style={{ color: "var(--danger)" }}>
            Shown once. Store it somewhere safe or generate a new code.
          </p>
          <Button variant="ghost" onClick={() => setIssued(null)}>
            Generate another
          </Button>
        </div>
      ) : (
        <div className="mt-4">
          <Button
            onClick={() => mutation.mutate()}
            disabled={mutation.isPending}
          >
            {mutation.isPending ? "Generating…" : "Generate pairing code"}
          </Button>
          {mutation.isError ? (
            <p className="mt-3 text-sm" style={{ color: "var(--danger)" }} role="alert">
              {mutation.error instanceof ApiRequestError
                ? mutation.error.message
                : "Failed to generate code."}
            </p>
          ) : null}
        </div>
      )}
    </Card>
  );
}
