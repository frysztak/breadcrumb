import { defineConfig } from "drizzle-kit";

// dbCredentials fall back to the local compose stack (docker/docker-compose.yml)
// so `drizzle-kit generate` works without env; `drizzle-kit migrate` is
// superseded by `bun src/db/migrate.ts` (just db-migrate), which reads
// DATABASE_URL from the Zod boot config.
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema/*.ts",
  out: "./src/db/migrations",
  dbCredentials: {
    url:
      process.env.DATABASE_URL ??
      "postgres://breadcrumb:breadcrumb@localhost:5432/breadcrumb",
  },
});
