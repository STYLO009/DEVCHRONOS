// Force the test database before any test module imports @/lib/prisma.
// The schema is created once per run by `prisma migrate deploy` (see package.json test script).
process.env["DATABASE_URL"] =
  process.env["TEST_DATABASE_URL"] ??
  "postgresql://devchronos:devchronos-local-change-me@127.0.0.1:5435/devchronos_test";
process.env["AUTH_SECRET"] = process.env["AUTH_SECRET"] ?? "test-secret-not-for-production";
process.env["NODE_ENV"] = "test";
