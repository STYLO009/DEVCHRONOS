import { describe, expect, it } from "vitest";
import { generatePairingCode, normalizePairingCode, randomToken, sha256Hex } from "@/lib/tokens";
import { hashPassword, verifyPassword } from "@/lib/password";
import { RateLimiter } from "@/lib/rate-limit";

describe("pairing codes", () => {
  it("formats as XXXX-XXXX-XXXX with an unambiguous alphabet", () => {
    const { code, normalized } = generatePairingCode();
    expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(normalized).toHaveLength(12);
    expect(normalizePairingCode(code)).toBe(normalized);
    expect(normalizePairingCode(code.toLowerCase())).toBe(normalized);
    // No 0/O/1/I (visually ambiguous when read aloud).
    expect(normalized).not.toMatch(/[0OI1]/);
  });

  it("does not repeat codes", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 500; i++) seen.add(generatePairingCode().normalized);
    expect(seen.size).toBe(500);
  });
});

describe("password hashing", () => {
  it("verifies a correct password and rejects a wrong one", async () => {
    const hash = await hashPassword("correct horse battery staple");
    expect(hash.startsWith("scrypt$")).toBe(true);
    expect(await verifyPassword("correct horse battery staple", hash)).toBe(true);
    expect(await verifyPassword("wrong password", hash)).toBe(false);
  });

  it("produces unique hashes for the same password (salted)", async () => {
    const a = await hashPassword("same-password-123");
    const b = await hashPassword("same-password-123");
    expect(a).not.toBe(b);
    expect(await verifyPassword("same-password-123", a)).toBe(true);
    expect(await verifyPassword("same-password-123", b)).toBe(true);
  });

  it("rejects malformed stored hashes without throwing", async () => {
    expect(await verifyPassword("x", "not-a-hash")).toBe(false);
    expect(await verifyPassword("x", "scrypt$1$1$1$aa$bb")).toBe(false);
    expect(await verifyPassword("x", "scrypt$999999999$8$1$aa$bb")).toBe(false);
  });
});

describe("RateLimiter", () => {
  it("allows up to capacity then rejects until refill", () => {
    let now = 1_000_000;
    const limiter = new RateLimiter(3, 1, () => now);
    expect(limiter.take("k")).toBe(true);
    expect(limiter.take("k")).toBe(true);
    expect(limiter.take("k")).toBe(true);
    expect(limiter.take("k")).toBe(false);
    now += 1_000; // +1 token
    expect(limiter.take("k")).toBe(true);
    expect(limiter.take("k")).toBe(false);
  });

  it("keeps keys independent", () => {
    const limiter = new RateLimiter(1, 0, () => 0);
    expect(limiter.take("a")).toBe(true);
    expect(limiter.take("a")).toBe(false);
    expect(limiter.take("b")).toBe(true);
  });
});

describe("tokens", () => {
  it("randomToken is url-safe and unique", () => {
    const a = randomToken();
    const b = randomToken();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(a.length).toBeGreaterThanOrEqual(43); // 32 bytes base64url
  });

  it("sha256Hex is stable", () => {
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });
});
