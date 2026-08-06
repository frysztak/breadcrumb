import { fileURLToPath } from "node:url";

import { PostgreSqlContainer } from "@testcontainers/postgresql";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import type { Pool } from "pg";
import { afterAll, afterEach, beforeEach } from "vitest";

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
 *   const { db } = await useTestDb({           // boots once, sets DATABASE_URL
 *     env: { SESSION_COOKIE_NAME: "test_session" },
 *   });
 *   useRollback();                             // BEGIN/ROLLBACK per test
 *   const { users } = await import("../../src/db/schema/index.js");
 *
 * Requirements / notes:
 *  - ENV overrides go through useTestDb({ env }) — they are applied BEFORE
 *    config.ts snapshots the environment, so the boot order of files sharing
 *    a worker cannot change the config a test sees. All src modules that
 *    snapshot env at load must be imported AFTER useTestDb() resolves
 *    (dynamic import, as everywhere in this suite).
 *  - DATABASE_POOL_MAX is forced to 1 so BEGIN/ROLLBACK wraps every query
 *    (the client pool would otherwise round-robin connections and the
 *    rollback would silently not stick). Tests needing REAL concurrency
 *    (graphile-worker, LISTEN/NOTIFY) keep their own container + pools and do
 *    NOT use this harness.
 *  - db.transaction() inside a harness test is emulated with SAVEPOINTs
 *    (installSavepointTransactions): drizzle's top-level transaction issues a
 *    raw BEGIN (and pool.connect()), which inside the outer transaction would
 *    be ignored-then-committed — silently committing the harness rollback
 *    boundary. The emulation keeps nested transactional code (e.g. jobs'
 *    transactional enqueue) correct under per-test rollback.
 *  - TIME IS FROZEN inside a test: now()/transaction_timestamp() and every
 *    defaultNow() column return the BEGIN timestamp. Assertions that need
 *    wall-clock progress (e.g. an expires_at sweep) must use
 *    clock_timestamp() or explicit timestamps, not now().
 *  - The container is torn down when the last user in a worker finishes
 *    (useRollback registers the refcounted afterAll); testcontainers' Ryuk
 *    reaper is the safety net for processes that exit without one.
 */

// Final, pinned image — same tag as docker compose. Never float the tag:
// an unpinned image makes vector-index failures non-reproducible (raz.27).
const IMAGE = "tensorchord/vchord-postgres:pg18-v1.1.1";

/** The exact client db type (schema-parameterized + $client), so harness
 * handles satisfy Context.db (typeof client db). */
export type Db = (typeof import("../../src/db/client.js"))["db"];

export interface HarnessOptions {
  /** Env vars applied BEFORE config.ts loads (boot-time snapshot). */
  env?: Record<string, string>;
}

export interface HarnessDb {
  db: Db;
  pool: Pool;
  container: StartedPostgreSqlContainer;
}

let bootPromise: Promise<HarnessDb> | null = null;
let inOuterTx = false;
let savepointSeq = 0;
// Files using the harness in THIS worker; drives the refcounted teardown.
let users = 0;

/** Boots the shared container (once per worker) and resolves the db handle. */
export function useTestDb(options: HarnessOptions = {}): Promise<HarnessDb> {
  if (bootPromise === null) bootPromise = boot(options.env ?? {});
  return bootPromise;
}

async function boot(env: Record<string, string>): Promise<HarnessDb> {
  const container = await new PostgreSqlContainer(IMAGE).start();
  process.env.DATABASE_URL = container.getConnectionUri();
  // Single connection so the per-test transaction actually wraps every query.
  process.env.DATABASE_POOL_MAX = "1";
  for (const [key, value] of Object.entries(env)) process.env[key] = value;

  const client = await import("../../src/db/client.js");
  await migrate(client.db, {
    migrationsFolder: fileURLToPath(
      new URL("../../src/db/migrations", import.meta.url),
    ),
  });
  const { seedUnits } = await import("../../src/db/seed/units.js");
  await seedUnits(client.db);

  installSavepointTransactions(client.db);
  return { db: client.db, pool: client.pool, container };
}

/**
 * Replaces db.transaction() while the harness outer transaction is open:
 * drizzle's version issues a raw BEGIN (and pool.connect() — a deadlock on a
 * max-1 pool) which Postgres ignores inside the outer transaction and whose
 * COMMIT would then commit the OUTER transaction, silently breaking per-test
 * rollback. The emulation uses SAVEPOINT/RELEASE/ROLLBACK TO, matching
 * drizzle's own nested-transaction semantics.
 */
function installSavepointTransactions(db: Db): void {
  const original = db.transaction.bind(db) as Db["transaction"];
  db.transaction = ((fn: unknown, config: unknown) => {
    if (!inOuterTx) return original(fn as never, config as never);
    const name = `harness_sp_${savepointSeq++}`;
    return (async () => {
      await db.execute(sql`SAVEPOINT ${sql.raw(name)}`);
      try {
        // The tx handle is the patched db itself: inserts/selects land on the
        // same connection (savepoint scope), and nested tx.transaction() calls
        // recurse through this interceptor to nested savepoints.
        const result = await (fn as (tx: Db) => Promise<unknown>)(db);
        await db.execute(sql`RELEASE SAVEPOINT ${sql.raw(name)}`);
        return result;
      } catch (err) {
        await db.execute(sql`ROLLBACK TO SAVEPOINT ${sql.raw(name)}`);
        throw err;
      }
    })();
  }) as Db["transaction"];
}

/**
 * Per-test isolation: BEGIN before each test, ROLLBACK after. State written
 * by one test is invisible to the next and to every other file sharing the
 * container (acceptance: "Test DB state does not leak between test files").
 *
 * Also registers the worker's refcounted teardown: the container + pool shut
 * down when the last file using the harness finishes (per-file workers stop
 * immediately; a shared worker stops after its last file).
 */
export function useRollback(): void {
  // Count per FILE (one useRollback() call per file, top of module).
  users += 1;
  afterAll(async () => {
    users -= 1;
    if (users > 0 || bootPromise === null) return;
    const booted = bootPromise;
    bootPromise = null;
    const { pool, container } = await booted;
    try {
      await pool.end();
    } finally {
      await container.stop();
    }
  }, 60_000);

  // Generous timeouts: the FIRST beforeEach in a worker boots the container
  // (~3s alone, longer when 13 containers boot in parallel across files).
  beforeEach(async () => {
    inOuterTx = false;
    const { db } = await useTestDb();
    await db.execute(sql`BEGIN`);
    inOuterTx = true;
  }, 180_000);
  afterEach(async () => {
    const { db } = await useTestDb();
    await db.execute(sql`ROLLBACK`);
    inOuterTx = false;
  }, 180_000);
}
