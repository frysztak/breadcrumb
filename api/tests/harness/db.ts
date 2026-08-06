import { fileURLToPath } from "node:url";

import { PostgreSqlContainer } from "@testcontainers/postgresql";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";
import { afterEach, beforeEach } from "vitest";

/**
 * Shared test database harness (breadcrumb-raz.27).
 *
 * ONE pinned container per vitest worker, migrations + unit seed applied at
 * boot, then per-test isolation via BEGIN/ROLLBACK on a single-connection
 * pool — no mocks, because FTS/vector/SKIP LOCKED are untestable against one
 * (TECH_DESIGN T13).
 *
 * Usage in a test file (top of file):
 *
 *   process.env.SESSION_TTL_DAYS = "30";     // env BEFORE the harness boots
 *   const { db } = await useTestDb();        // boots once, sets DATABASE_URL
 *   useRollback();                           // BEGIN/ROLLBACK per test
 *   const { users } = await import("../../src/db/schema/index.js");
 *
 * Requirements / notes:
 *  - All src modules that snapshot env at load (config.ts, db/client.ts) must
 *    be imported AFTER useTestDb() resolves — dynamic import, as everywhere in
 *    this suite.
 *  - DATABASE_POOL_MAX is forced to 1 so BEGIN/ROLLBACK wraps every query
 *    (the client pool would otherwise round-robin connections and the
 *    rollback would silently not stick). Tests needing real concurrency
 *    (jobs, SSE) keep their own container + pools and do NOT use this harness.
 *  - One container per worker: with vitest's default per-file workers that is
 *    one container per file using the harness. Moving to
 *    poolOptions.forks.singleFork collapses it to one per run, once the rest
 *    of the suite converts off per-file containers.
 *  - The container is left to testcontainers' Ryuk reaper on process exit —
 *    do not call container.stop() here, files share the instance.
 */

// Final, pinned image — same tag as docker compose. Never float the tag:
// an unpinned image makes vector-index failures non-reproducible (raz.27).
const IMAGE = "tensorchord/vchord-postgres:pg18-v1.1.1";

export interface HarnessDb {
  db: NodePgDatabase;
  pool: Pool;
  container: StartedPostgreSqlContainer;
}

let bootPromise: Promise<HarnessDb> | null = null;

/** Boots the shared container (once per worker) and resolves the db handle. */
export function useTestDb(): Promise<HarnessDb> {
  if (bootPromise === null) bootPromise = boot();
  return bootPromise;
}

async function boot(): Promise<HarnessDb> {
  const container = await new PostgreSqlContainer(IMAGE).start();
  process.env.DATABASE_URL = container.getConnectionUri();
  // Single connection so the per-test transaction actually wraps every query.
  process.env.DATABASE_POOL_MAX = "1";

  const { db, pool } = await import("../../src/db/client.js");
  await migrate(db, {
    migrationsFolder: fileURLToPath(
      new URL("../../src/db/migrations", import.meta.url),
    ),
  });
  const { seedUnits } = await import("../../src/db/seed/units.js");
  await seedUnits(db);

  return { db, pool, container };
}

/**
 * Per-test isolation: BEGIN before each test, ROLLBACK after. State written
 * by one test is invisible to the next and to every other file sharing the
 * container (acceptance: "Test DB state does not leak between test files").
 */
export function useRollback(): void {
  // Generous timeouts: the FIRST beforeEach in a worker boots the container
  // (~3s alone, longer when 13 containers boot in parallel across files).
  beforeEach(async () => {
    const { db } = await useTestDb();
    await db.execute(sql`BEGIN`);
  }, 180_000);
  afterEach(async () => {
    const { db } = await useTestDb();
    await db.execute(sql`ROLLBACK`);
  }, 180_000);
}
