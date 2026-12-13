/**
 * Workspace root path validation — path traversal and boundary rules
 * (docs/THREAT-MODEL.md B2). Every workspace registration goes through here.
 */
import { realpathSync, statSync } from "node:fs";
import path from "node:path";

export type WorkspaceRootResult =
  | { ok: true; rootPath: string; rootPathHash: string }
  | { ok: false; reason: string };

export function validateWorkspaceRoot(input: string): WorkspaceRootResult {
  const trimmed = input.trim();
  if (!trimmed) return { ok: false, reason: "root path is required" };
  if (trimmed.includes("\0")) return { ok: false, reason: "root path contains a NUL byte" };
  if (!path.isAbsolute(trimmed)) {
    return { ok: false, reason: "root path must be an absolute path" };
  }
  if (/^[\\/]{2}[^\\/]/.test(trimmed)) {
    return { ok: false, reason: "UNC/network paths are not supported as workspaces" };
  }

  const resolved = path.resolve(trimmed);
  const root = path.parse(resolved).root;
  if (resolved === root) return { ok: false, reason: "filesystem root cannot be a workspace" };

  let stat: ReturnType<typeof statSync>;
  try {
    stat = statSync(resolved);
  } catch {
    return { ok: false, reason: "root path does not exist" };
  }
  if (!stat.isDirectory()) return { ok: false, reason: "root path must be a directory" };

  // Canonicalize (symlink/junction-aware). If realpath escapes to a root, reject.
  let real: string;
  try {
    real = realpathSync(resolved);
  } catch {
    return { ok: false, reason: "root path could not be resolved" };
  }
  if (real === path.parse(real).root) {
    return { ok: false, reason: "root path resolves to a filesystem root" };
  }

  const rootPathHash = process.platform === "win32" ? real.toLowerCase() : real;
  return { ok: true, rootPath: real, rootPathHash };
}
