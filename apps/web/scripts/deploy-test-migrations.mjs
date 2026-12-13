// Applies Prisma migrations to the TEST database before vitest runs.
// package.json scripts cannot set env vars cross-platform without extra deps,
// so the DATABASE_URL override lives here.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const testUrl =
  process.env["TEST_DATABASE_URL"] ??
  "postgresql://devchronos:devchronos-local-change-me@127.0.0.1:5435/devchronos_test";

process.env["DATABASE_URL"] = testUrl;

const here = path.dirname(fileURLToPath(import.meta.url));
const prismaBin = path.join(here, "..", "node_modules", ".bin", "prisma");
const cmd = existsSync(prismaBin) ? prismaBin : "prisma";

const result = spawnSync(cmd, ["migrate", "deploy"], {
  stdio: "inherit",
  shell: process.platform === "win32",
  env: process.env,
});

process.exit(result.status ?? 1);
