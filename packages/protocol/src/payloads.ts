/**
 * Type-specific event payloads. One zod schema per registered EVENT_TYPE.
 *
 * Rules (see docs/EVENT-PROTOCOL.md §4):
 *  - payloads are structured data, never shell fragments;
 *  - secrets must already be redacted by the bridge before this point;
 *  - URLs carry origin+path only; config events carry keys, never values.
 */
import { z } from "zod";
import type { EventType } from "./envelope";

const relPath = z
  .string()
  .min(1)
  .max(1024)
  .refine((p) => !p.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(p) && !p.includes(".."), {
    message: "expected a workspace-relative path without traversal",
  });

const argv = z.array(z.string().min(1).max(4096)).min(1).max(64);

export const payloads = {
  "workspace.registered": z.object({
    rootPath: z.string().min(1),
    platform: z.enum(["win32", "linux", "darwin"]),
  }),
  "workspace.updated": z.object({
    changes: z.array(z.string().min(1).max(64)).min(1).max(32),
  }),
  "session.started": z.object({
    origin: z.enum(["cli", "vscode", "web", "chrome"]),
    title: z.string().max(256).optional(),
  }),
  "session.ended": z.object({
    reason: z.enum(["user", "idle", "shutdown", "error"]).optional(),
  }),
  "client.paired": z.object({
    clientId: z.string().min(1).max(128),
    kind: z.enum(["vscode", "chrome", "cli", "bridge", "web", "desktop"]),
    displayName: z.string().max(128),
  }),
  "client.revoked": z.object({
    clientId: z.string().min(1).max(128),
  }),
  "file.modified": z.object({
    relPath,
    changeKind: z.enum(["added", "modified", "deleted"]),
    linesAdded: z.number().int().nonnegative().optional(),
    linesRemoved: z.number().int().nonnegative().optional(),
    snapshotId: z.string().max(128).optional(),
    diffRef: z.string().max(256).optional(),
  }),
  "git.staged": z.object({
    files: z.array(relPath).min(1).max(500),
  }),
  "git.commit": z.object({
    sha: z.string().regex(/^[0-9a-f]{7,40}$/),
    shortSha: z.string().regex(/^[0-9a-f]{7,40}$/),
    message: z.string().max(4096),
  }),
  "git.conflict": z.object({
    files: z.array(relPath).min(1).max(500),
  }),
  "git.branch_changed": z.object({
    branch: z.string().min(1).max(256),
    headSha: z.string().regex(/^[0-9a-f]{7,40}$/),
  }),
  "command.started": z.object({
    argv,
    cwd: z.string().min(1),
    source: z.enum(["cli", "vscode", "bridge", "user"]),
  }),
  "command.ok": z.object({
    argv,
    exitCode: z.number().int(),
    durationMs: z.number().nonnegative(),
    stdoutRef: z.string().max(256).optional(),
  }),
  "command.failed": z.object({
    argv,
    exitCode: z.number().int(),
    durationMs: z.number().nonnegative(),
    stderrRef: z.string().max(256).optional(),
    /** Sanitized excerpt (≤ 8 KB after redaction) — observed fact, not a hypothesis. */
    stderrExcerpt: z.string().max(16384).optional(),
  }),
  "build.failed": z.object({
    tool: z.string().min(1).max(128),
    exitCode: z.number().int(),
    errorExcerpt: z.string().max(16384).optional(),
  }),
  "runtime.error": z.object({
    process: z.string().min(1).max(256),
    kind: z.string().min(1).max(64),
    stackExcerpt: z.string().max(16384).optional(),
  }),
  "port.in_use": z.object({
    port: z.number().int().min(1).max(65535),
    pid: z.number().int().positive().optional(),
    processName: z.string().max(256).optional(),
    protocol: z.enum(["tcp", "tcp6", "udp", "udp6", "unknown"]).optional(),
    /** How confident the OS adapter is about attributing the port to a process. */
    confidence: z.enum(["high", "low"]).default("high"),
  }),
  "dependency.changed": z.object({
    manager: z.enum(["npm", "pnpm", "yarn", "pip", "uv", "poetry", "cargo", "go", "other"]),
    added: z.array(z.string().max(256)).max(200).default([]),
    removed: z.array(z.string().max(256)).max(200).default([]),
    lockfileChanged: z.boolean().default(false),
  }),
  "config.changed": z.object({
    relPath,
    /** Keys only — config values are never captured. */
    keysChanged: z.array(z.string().max(256)).max(100).default([]),
  }),
  "system.heartbeat": z.object({
    component: z.string().min(1).max(64),
    version: z.string().min(1).max(64),
  }),
  "system.error": z.object({
    component: z.string().min(1).max(64),
    message: z.string().max(4096),
  }),
} as const satisfies Record<EventType, z.ZodType>;

export type PayloadOf<T extends EventType> = z.infer<(typeof payloads)[T]>;

/** Runtime registry used for validation and by codegen. */
export const payloadRegistry: Record<EventType, z.ZodType> = payloads;
