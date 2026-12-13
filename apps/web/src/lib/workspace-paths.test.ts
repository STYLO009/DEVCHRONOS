import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { validateWorkspaceRoot } from "@/lib/workspace-paths";

/**
 * Workspace root validation (docs/THREAT-MODEL.md B2, AT-1.2).
 * Traversal / boundary rules must hold before a root ever reaches the registry.
 */

function tempDir(): string {
  return mkdtempSync(path.join(tmpdir(), "devchronos-ws-"));
}

describe("validateWorkspaceRoot", () => {
  it("accepts a real directory", () => {
    const dir = tempDir();
    const result = validateWorkspaceRoot(dir);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(path.isAbsolute(result.rootPath)).toBe(true);
      expect(result.rootPathHash.length).toBeGreaterThan(0);
    }
  });

  it("normalizes separators and resolves to a canonical path", () => {
    const dir = tempDir();
    mkdirSync(path.join(dir, "sub"), { recursive: true });
    const messy = `${dir}${path.sep}sub${path.sep}${path.sep}..${path.sep}sub`;
    const result = validateWorkspaceRoot(messy);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.rootPath).toBe(path.join(dir, "sub"));
  });

  it("rejects relative paths", () => {
    expect(validateWorkspaceRoot("relative/path").ok).toBe(false);
    expect(validateWorkspaceRoot("").ok).toBe(false);
    expect(validateWorkspaceRoot("   ").ok).toBe(false);
  });

  it("rejects NUL bytes", () => {
    const result = validateWorkspaceRoot(`${tempDir()}\0etc`);
    expect(result.ok).toBe(false);
  });

  it("rejects UNC/network paths", () => {
    expect(validateWorkspaceRoot("\\\\server\\share\\project").ok).toBe(false);
    expect(validateWorkspaceRoot("//server/share/project").ok).toBe(false);
  });

  it("rejects the filesystem root", () => {
    expect(validateWorkspaceRoot(path.parse(process.cwd()).root).ok).toBe(false);
  });

  it("rejects non-existent paths", () => {
    const result = validateWorkspaceRoot(path.join(tempDir(), "does-not-exist"));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("does not exist");
  });

  it("rejects files (must be a directory)", () => {
    const dir = tempDir();
    const file = path.join(dir, "file.txt");
    writeFileSync(file, "x");
    const result = validateWorkspaceRoot(file);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("directory");
  });

  it("produces a case-folded hash on win32 for identical roots", () => {
    const dir = tempDir();
    const a = validateWorkspaceRoot(dir);
    const b = validateWorkspaceRoot(dir.toUpperCase());
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);
    if (a.ok && b.ok) expect(a.rootPathHash).toBe(b.rootPathHash);
  });
});
