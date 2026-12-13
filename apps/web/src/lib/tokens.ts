/** Random tokens and hashing helpers (pairing codes, client tokens, args hashes). */
import { createHash, randomBytes, randomInt } from "node:crypto";

/** URL-safe random token (default 32 bytes = 256 bits). Shown to the user exactly once. */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTVWXYZ23456789"; // no 0/O/1/I

/**
 * One-time pairing code, 12 chars in XXXX-XXXX-XXXX groups (~60 bits).
 * byte % 32 is uniform (256 % 32 === 0), so no modulo bias.
 */
export function generatePairingCode(): { code: string; normalized: string } {
  let out = "";
  for (let i = 0; i < 12; i++) {
    out += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  }
  const groups = [out.slice(0, 4), out.slice(4, 8), out.slice(8, 12)];
  return { code: groups.join("-"), normalized: out };
}

/** Codes are looked up by hashing the dash-free uppercase form. */
export function normalizePairingCode(code: string): string {
  return code.replace(/-/g, "").trim().toUpperCase();
}
