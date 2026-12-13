/**
 * Generates JSON Schema files (schemas/) from the zod contracts in src/.
 * Run via `bun run gen`; `bun run check` regenerates and fails on any drift (CI).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { EventEnvelope } from "../src/envelope";
import { payloads } from "../src/payloads";
import { ApiError, IngestResult } from "../src/api";

const HERE = dirname(fileURLToPath(import.meta.url));
export const SCHEMAS_DIR = join(HERE, "..", "schemas");

const TARGET = { target: "draft-2020-12", io: "input" } as const;

function toJsonSchema(schema: z.ZodType): Record<string, unknown> {
  return z.toJSONSchema(schema, TARGET) as Record<string, unknown>;
}

/** All generated artifacts as path → content. Used by gen and the drift test. */
export function buildSchemas(): Map<string, string> {
  const out = new Map<string, string>();
  out.set("envelope.schema.json", JSON.stringify(toJsonSchema(EventEnvelope), null, 2) + "\n");
  out.set("api-error.schema.json", JSON.stringify(toJsonSchema(ApiError), null, 2) + "\n");
  out.set("ingest-result.schema.json", JSON.stringify(toJsonSchema(IngestResult), null, 2) + "\n");
  for (const [type, schema] of Object.entries(payloads)) {
    out.set(`payloads/${type}.schema.json`, JSON.stringify(toJsonSchema(schema), null, 2) + "\n");
  }
  return out;
}

function main(): void {
  const files = buildSchemas();
  for (const [rel, content] of files) {
    const target = join(SCHEMAS_DIR, rel);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, "utf8");
  }
  console.log(`generated ${files.size} schema files into ${SCHEMAS_DIR}`);
}

main();
