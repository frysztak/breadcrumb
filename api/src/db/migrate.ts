import { migrate } from "drizzle-orm/node-postgres/migrator";
import { fileURLToPath } from "node:url";

import { db } from "./client.js";
import { logger } from "../logger.js";

// MIGRATIONS_DIR overrides for the compiled Docker binary, where the SQL files
// are copied to a fixed path (docker/Dockerfile) instead of sitting next to
// the module.
const migrationsFolder =
  process.env.MIGRATIONS_DIR ??
  fileURLToPath(new URL("./migrations", import.meta.url));

/**
 * Apply pending migrations. Runs at API boot (main.ts) and via `just
 * db-migrate` (db/migrate-cli.ts).
 */
export async function runMigrations(): Promise<void> {
  await migrate(db, { migrationsFolder });
  logger.info("migrations applied");
}
