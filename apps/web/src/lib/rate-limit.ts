/**
 * In-process token-bucket rate limiter (single Next.js process).
 * M1 scope: enough to blunt brute-force and floods on loopback/dev deployments;
 * a shared store is needed if the API is ever scaled horizontally (documented
 * limitation — see docs/UNCERTAINTIES.md at M6).
 */

interface Bucket {
  tokens: number;
  updatedAt: number;
}

export class RateLimiter {
  private readonly buckets = new Map<string, Bucket>();

  constructor(
    private readonly capacity: number,
    private readonly refillPerSecond: number,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** Returns true when the request may proceed, false when limited. */
  take(key: string, cost = 1): boolean {
    const t = this.now();
    let bucket = this.buckets.get(key);
    if (!bucket) {
      if (this.buckets.size > 10_000) this.prune(t);
      bucket = { tokens: this.capacity, updatedAt: t };
      this.buckets.set(key, bucket);
    }
    const elapsedSec = Math.max(0, (t - bucket.updatedAt) / 1000);
    bucket.tokens = Math.min(this.capacity, bucket.tokens + elapsedSec * this.refillPerSecond);
    bucket.updatedAt = t;
    if (bucket.tokens >= cost) {
      bucket.tokens -= cost;
      return true;
    }
    return false;
  }

  private prune(now: number): void {
    for (const [key, bucket] of this.buckets) {
      if (now - bucket.updatedAt > 10 * 60 * 1000) this.buckets.delete(key);
    }
  }
}

/** Shared limiters (module singleton per server process). */
export const loginLimiter = new RateLimiter(10, 10 / 60); // 10 immediate, +1 per 6 s
export const registerLimiter = new RateLimiter(5, 5 / 60);
export const pairingExchangeLimiter = new RateLimiter(10, 10 / 60);
export const ingestLimiter = new RateLimiter(240, 4); // batches: 240 burst, +4/s

/** Best-effort client address for loopback/dev traffic. */
export function clientIp(request: Request): string {
  const fwd = request.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0]!.trim();
  return "unknown";
}
