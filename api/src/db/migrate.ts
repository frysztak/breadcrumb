import { migrate } from "drizzle-orm/node-postgres/migrator";
import { runMigrations as graphileWorkerMigrate } from "graphile-worker";
import { fileURLToPath } from "node:url";

import { drizzle } from "drizzle-orm/node-postgres";

import { pool } from "./client.js";
import { logger } from "../logger.js";

// MIGRATIONS_DIR overrides for the compiled Docker binary, where the SQL files
// are copied to a fixed path (docker/Dockerfile) instead of sitting next to
// the module.
const migrationsFolder =
  process.env.MIGRATIONS_DIR ??
  fileURLToPath(new URL("./migrations", import.meta.url));

// Arbitrary-but-stable bigint for the boot-time migration lock. Must match
// across processes (api, worker, CLI) — it does, it's code, not config.
const MIGRATION_LOCK_ID = 7_241_000_001;

/**
 * Apply pending migrations. Runs at API boot (main.ts), worker boot
 * (worker.ts) and via `just db-migrate` (db/migrate-cli.ts).
 *
 * Two layers, in order:
 *  1. our Drizzle migrations (public schema, app tables);
 *  2. graphile-worker's own schema installer (graphile_worker.*) — the queue
 *     library owns its internal schema, so we call its migrate() rather than
 *     tracking its DDL in a Drizzle migration we'd have to regenerate on
 *     every graphile-worker bump (breadcrumb-raz.12).
 *
 * CONCURRENCY: `just dev` boots api and worker in parallel (justfile
 * [parallel]), and both call runMigrations(). Drizzle's migrator takes no
 * lock — it reads the newest __drizzle_migrations row and applies every newer
 * migration in one transaction, so two racers both run the same DDL and the
 * loser dies with 42P07/42710 or deadlocks. (graphile-worker's migrator is
 * safe on its own: it inserts the migration row first and treats a clash as
 * success.) So the whole run holds a session-scoped pg_advisory_lock, and the
 * Drizzle migrate runs on that same locked session: drizzle(client) wraps the
 * one client, so its statements share the lock.
 */
export async function runMigrations(): Promise<void> {
  // A dedicated client for the advisory lock: session-level locks only guard
  // the session that holds them, and pool clients are interchangeable, so we
  // need the lock AND the migrate statements on one session.
  const lockClient = await pool.connect();
  try {
    await lockClient.query("SELECT pg_advisory_lock($1)", [
      MIGRATION_LOCK_ID,
    ]);
    await migrate(drizzle(lockClient), { migrationsFolder });
    await graphileWorkerMigrate({ pgPool: pool });
  } finally {
    await lockClient
      .query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_ID])
      .catch((err: unknown) =>
        logger.error({ err }, "failed to release migration lock"),
      );
    lockClient.release();
  }
  logger.info("migrations applied (drizzle + graphile_worker)");
}
