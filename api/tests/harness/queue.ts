import { sql } from "drizzle-orm";

import type { Db } from "./db.js";

/**
 * Shared graphile-worker test helpers (raz.27) — the queue side of the
 * import pipeline. capture.test.ts, blobs.test.ts and jobs.test.ts used to
 * duplicate this boilerplate (throwaway pg Pool + runMigrations + an
 * identical enqueuedForJob query) verbatim; a future change to the
 * graphile_worker schema or to how tasks are registered had to be mirrored
 * in every copy. This module is the single home.
 *
 *  - installGraphileWorkerSchema(): runs graphile-worker's own schema
 *    installer on a throwaway pool. The harness's runMigrations cannot do
 *    this (deadlock note in foods.test.ts): it holds the ONLY pool
 *    connection (DATABASE_POOL_MAX=1) for its advisory lock, so
 *    graphileWorkerMigrate's own pool.connect() deadlocks. A private pool
 *    keeps the migration off the rollback boundary too.
 *  - registerImportTasks(): imports the task registry so enqueue-by-name
 *    (imports.<step>) finds its task + payload schema.
 *  - enqueuedForJob(): how many queued graphile jobs exist for a task whose
 *    payload names this import job — the queue side of "enqueued FOR THIS
 *    job". Payload lives in _private_jobs and the task name in
 *    _private_tasks (the public jobs view is a join of the two).
 */
export async function installGraphileWorkerSchema(): Promise<void> {
  const { Pool } = await import("pg");
  const { runMigrations } = await import("graphile-worker");
  const migratorPool = new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 2,
  });
  await runMigrations({ pgPool: migratorPool });
  await migratorPool.end();
}

export async function registerImportTasks(): Promise<void> {
  await import("../../src/jobs/tasks/index.js");
}

export async function enqueuedForJob(
  db: Db,
  task: string,
  importJobId: string,
): Promise<number> {
  const rows = await db.execute(
    sql`select count(*)::int as n
        from graphile_worker._private_jobs j
        join graphile_worker._private_tasks t on t.id = j.task_id
        where t.identifier = ${task} and j.payload->>'importJobId' = ${importJobId}`,
  );
  return rows.rows[0].n as number;
}
