import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // @devchronos/protocol ships TypeScript source (single contract source of truth).
  transpilePackages: ["@devchronos/protocol"],
  // Local-first: no telemetry, no external font/image fetches.
  images: { unoptimized: true },
};

export default nextConfig;
