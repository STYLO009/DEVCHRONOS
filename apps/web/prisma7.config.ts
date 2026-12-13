import "dotenv/config";
import { defineConfig } from "prisma/config";

// Prisma 7 does not load env files itself — see docs/UNCERTAINTIES.md tooling notes.
export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  datasource: {
    url: process.env["DATABASE_URL"],
  },
});
