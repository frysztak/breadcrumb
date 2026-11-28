import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Runner } from "graphile-worker";
import { run } from "graphile-worker";
import type { Pool } from "pg";
import { z } from "zod";

import * as schema from "../../src/db/schema/index.js";

/** z.object from a plain shape, matching the project's zod v4 usage. */
function schemaFor(shape: Record<string, "string" | "uuid">) {
  return z.object(
    Object.fromEntries(
      Object.entries(shape).map(([k, kind]) => [
        k,
        kind === "uuid" ? z.string().uuid() : z.string(),
      ]),
    ),
  );
}

/**
 * breadcrumb-raz.12: the jobs/ interface over graphile-worker.
 *
 * Starts a throwaway vchord-postgres container, applies the full migration
 * chain (drizzle + graphile_worker schema installer), registers scratch
 * tasks, and verifies the four guarantees that matter:
 *
 *  - transactional enqueue: rollback leaves no job row; commit leaves exactly
 *    one, and a running worker executes the handler
 *  - TransientError is retried with a growing delay, capped at maxAttempts
 *  - PermanentError is NOT retried: the import_job is marked failed with a
 *    mapped last_error and the queue job completes in one attempt
 *  - graceful stop lets an in-flight job finish (what SIGTERM triggers)
 *
 * The module-level db/client.js and jobs modules read DATABASE_URL at import,
 * so they are dynamic-imported AFTER the container URL is set — same pattern
 * as the other db/ tests. The graphile-worker runner runs with
 * noHandleSignals so vitest's own signal handling is never hijacked.
 */

let container: StartedPostgreSqlContainer;
let db: NodePgDatabase<typeof schema>;
let pool: Pool;
let jobs: typeof import("../../src/jobs/index.js");
let retry: typeof import("../../src/jobs/retry.js");
let runner: Runner;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Polls until `fn` is truthy or `timeoutMs` elapses. */
async function waitFor(
  desc: string,
  fn: () => Promise<boolean>,
  timeoutMs = 15_000,
  intervalMs = 100,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await sleep(intervalMs);
  }
  throw new Error(`timed out waiting for: ${desc}`);
}

async function eventCount(tag: string): Promise<number> {
  const rows = await db.execute(
    sql`SELECT count(*)::int AS n FROM job_test_events WHERE tag = ${tag}`,
  );
  return rows.rows[0].n as number;
}

beforeAll(async () => {
  container = await new PostgreSqlContainer(
    "tensorchord/vchord-postgres:pg18-v1.1.1",
  ).start();

  process.env.DATABASE_URL = container.getConnectionUri();
  ({ db, pool } = await import("../../src/db/client.js"));
  const { runMigrations } = await import("../../src/db/migrate.js");
  jobs = await import("../../src/jobs/index.js");
  retry = await import("../../src/jobs/retry.js");

  await runMigrations();

  // Scratch table for handler side-effects: a handler that ran (and finished)
  // inserts one row, so "how many times did this task execute" is observable
  // even for tasks that throw.
  await db.execute(sql`
    CREATE TABLE job_test_events (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      task text NOT NULL,
      tag text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  // Scratch tasks. Defined after the dynamic imports (defineTask needs the
  // module), before taskList() is read.
  jobs.defineTask({
    name: "test.record",
    schema: schemaFor({ tag: "string" }),
    run: async ({ payload }) => {
      await db.execute(sql`
        INSERT INTO job_test_events (task, tag) VALUES ('record', ${payload.tag})
      `);
    },
  });

  jobs.defineTask({
    name: "test.transient",
    schema: schemaFor({ tag: "string" }),
    run: async ({ payload }) => {
      // Record the attempt, then fail transiently: graphile-worker must
      // reschedule (attempts grow, run_at pushed into the future).
      await db.execute(sql`
        INSERT INTO job_test_events (task, tag) VALUES ('transient', ${payload.tag})
      `);
      throw new retry.TransientError("network hiccup — retry please");
    },
  });

  jobs.defineTask({
    name: "test.permanent",
    schema: schemaFor({ importJobId: "uuid", tag: "string" }),
    run: async ({ payload, helpers }) => {
      await retry.runImportStep({
        jobId: payload.importJobId,
        helpers,
        run: async () => {
          await db.execute(sql`
            INSERT INTO job_test_events (task, tag) VALUES ('permanent', ${payload.tag})
          `);
          throw new retry.PermanentError(
            "Unsupported input: the recipe has no ingredients",
          );
        },
      });
    },
  });

  jobs.defineTask({
    name: "test.exhausted",
    schema: schemaFor({ importJobId: "uuid", tag: "string" }),
    run: async ({ payload, helpers }) => {
      // Transient failures routed through runImportStep: after the final
      // attempt the wrapper must write the terminal state on import_jobs.
      await retry.runImportStep({
        jobId: payload.importJobId,
        helpers,
        run: async () => {
          await db.execute(sql`
            INSERT INTO job_test_events (task, tag) VALUES ('exhausted', ${payload.tag})
          `);
          throw new retry.TransientError("provider 503");
        },
      });
    },
  });

  jobs.defineTask({
    name: "test.slow",
    schema: schemaFor({ tag: "string" }),
    run: async ({ payload }) => {
      await sleep(800); // in-flight work that graceful stop must wait for
      await db.execute(sql`
        INSERT INTO job_test_events (task, tag) VALUES ('slow', ${payload.tag})
      `);
    },
  });

  runner = await run({
    pgPool: pool,
    concurrency: 2,
    pollInterval: 100,
    noHandleSignals: true,
    taskList: jobs.taskList(),
  });
}, 180_000);

afterAll(async () => {
  // The last test already stopped the runner; stop() throws on a second call.
  await runner.stop().catch(() => {});
  await pool.end();
  await container.stop();
}, 60_000);

describe("jobs/ interface over graphile-worker (breadcrumb-raz.12)", () => {
  it("enqueue inside a rolled-back transaction schedules no job", async () => {
    await db
      .transaction(async (tx) => {
        await jobs.enqueue(tx, "test.record", { tag: "rollback" });
        throw new Error("boom");
      })
      .catch(() => {});

    const rows = await db.execute(sql`
      SELECT count(*)::int AS n FROM graphile_worker.jobs
      WHERE task_identifier = 'test.record'
    `);
    expect(rows.rows[0].n).toBe(0);
  });

  it("enqueue inside a committed transaction schedules exactly one job and the handler runs", async () => {
    // Row-existence check on a FUTURE-scheduled job: runAt in 60s means the
    // running worker can't complete-and-delete it mid-assertion, so the count
    // is deterministic. (graphile fires pg_notify on insert, so an immediate
    // job can be gone within one round-trip of the commit.)
    await db.transaction(async (tx) => {
      await jobs.enqueue(
        tx,
        "test.record",
        { tag: "scheduled" },
        { runAt: new Date(Date.now() + 60_000) },
      );
    });
    const rows = await db.execute(sql`
      SELECT count(*)::int AS n FROM graphile_worker.jobs
      WHERE task_identifier = 'test.record'
    `);
    expect(rows.rows[0].n).toBe(1);

    // Handler execution is asserted purely via the side-effect.
    await db.transaction(async (tx) => {
      await jobs.enqueue(tx, "test.record", { tag: "committed" });
    });
    await waitFor("test.record handler to run", async () => {
      return (await eventCount("committed")) === 1;
    });
  });

  it("retries TransientError with a growing delay and stops at maxAttempts", async () => {
    const enqueuedAt = Date.now();
    await db.transaction(async (tx) => {
      await jobs.enqueue(
        tx,
        "test.transient",
        { tag: "flaky" },
        { maxAttempts: 2 },
      );
    });

    // Attempt 1 runs immediately and fails.
    await waitFor("first transient attempt to run", async () => {
      return (await eventCount("flaky")) === 1;
    });

    // The retry must be scheduled in the future, not immediately: graphile
    // pushes run_at out by exp(attempts) seconds (~2.7s after attempt 1).
    await waitFor("retry scheduled with a growing delay", async () => {
      const rows = await db.execute(sql`
        SELECT run_at FROM graphile_worker.jobs
        WHERE task_identifier = 'test.transient'
      `);
      if (rows.rows.length !== 1) return false;
      const runAt = new Date(rows.rows[0].run_at as string).getTime();
      return runAt > enqueuedAt + 1_000;
    });

    // Attempt 2 runs after the delay, fails again, hits maxAttempts.
    await waitFor("second transient attempt to run", async () => {
      return (await eventCount("flaky")) === 2;
    });
    const attempts = await db.execute(sql`
      SELECT attempts FROM graphile_worker.jobs
      WHERE task_identifier = 'test.transient'
    `);
    expect(attempts.rows[0].attempts).toBe(2);
  }, 30_000);

  it("does not retry PermanentError and marks the import_job failed with a mapped message", async () => {
    const [user] = await db
      .insert(schema.users)
      .values({
        email: "perm@example.com",
        passwordHash: "h",
        displayName: "P",
      })
      .returning({ id: schema.users.id });
    const [importJob] = await db
      .insert(schema.importJobs)
      .values({
        createdByUserId: user.id,
        inputKind: "text",
        inputRef: "perm.txt",
      })
      .returning({ id: schema.importJobs.id });

    await db.transaction(async (tx) => {
      await jobs.enqueue(tx, "test.permanent", {
        importJobId: importJob.id,
        tag: "nope",
      });
    });

    // Exactly one execution.
    await waitFor("permanent task to run", async () => {
      return (await eventCount("nope")) === 1;
    });

    // A retry would fire ~2.7s later; wait well past that window and prove
    // nothing else ran.
    await sleep(4_000);
    expect(await eventCount("nope")).toBe(1);

    const [failed] = await db
      .select()
      .from(schema.importJobs)
      .where(sql`${schema.importJobs.id} = ${importJob.id}`);
    expect(failed.status).toBe("failed");
    // raz.25: last_error is the JSON-serialized UserMessage — the curated
    // key (not the raw thrown string's stack), with the English fallback
    // text for logs riding along.
    expect(failed.lastError).toBe(
      JSON.stringify({
        key: "inbox:error.permanent",
        text: "Unsupported input: the recipe has no ingredients",
      }),
    );
  }, 30_000);

  it("marks the import_job failed when transient retries are exhausted", async () => {
    const [user] = await db
      .insert(schema.users)
      .values({
        email: "exhausted@example.com",
        passwordHash: "h",
        displayName: "E",
      })
      .returning({ id: schema.users.id });
    const [importJob] = await db
      .insert(schema.importJobs)
      .values({
        createdByUserId: user.id,
        inputKind: "text",
        inputRef: "exhausted.txt",
      })
      .returning({ id: schema.importJobs.id });

    await db.transaction(async (tx) => {
      await jobs.enqueue(
        tx,
        "test.exhausted",
        { importJobId: importJob.id, tag: "tired" },
        { maxAttempts: 2 },
      );
    });

    // Attempt 1 fails ~immediately, retry fires ~2.7s later, attempt 2 fails:
    // that final failure must write the terminal state (no queue retry left).
    // The task's event fires BEFORE its catch writes the row, so polling the
    // event count alone races the failImportJob commit (flake under parallel
    // load). Wait on the DB state itself: status 'failed' with the exhausted
    // key is only reachable from the FINAL attempt's exhausted branch, so
    // this also implies both attempts ran.
    await waitFor("job marked failed after exhausted retries", async () => {
      const [row] = await db
        .select()
        .from(schema.importJobs)
        .where(sql`${schema.importJobs.id} = ${importJob.id}`);
      return row?.status === "failed";
    });

    const [failed] = await db
      .select()
      .from(schema.importJobs)
      .where(sql`${schema.importJobs.id} = ${importJob.id}`);
    expect(failed.status).toBe("failed");
    expect(failed.lastError).toBe(
      JSON.stringify({ key: "inbox:error.exhausted" }),
    );
  }, 30_000);

  it("releases locks older than 15 minutes and leaves fresh locks alone (6x0)", async () => {
    const { releaseStaleJobLocks } =
      await import("../../src/jobs/stale-locks.js");
    const now = new Date();
    // Two synthetic jobs via the library's own add_job (which registers the
    // task row too), then lock them as if two workers picked them up: one 20
    // minutes ago (dead worker), one 5 minutes ago (live worker). run_at sits
    // in the future so the live runner never picks either up mid-test.
    // NOTE: separate statements — an UPDATE in the same WITH chain cannot
    // see rows a sibling add_job() just inserted (snapshot visibility).
    const insertJob = async (): Promise<number> => {
      const res = await db.execute(sql`
        SELECT id FROM graphile_worker.add_job(
          identifier => 'test.record',
          payload => '{}'::json,
          run_at => now() + interval '1 hour'
        )
      `);
      return res.rows[0].id as number;
    };
    const staleId = await insertJob();
    const freshId = await insertJob();
    await db.execute(sql`
      UPDATE graphile_worker._private_jobs
      SET locked_at = now() - interval '20 minutes', locked_by = 'dead-worker'
      WHERE id = ${staleId}
    `);
    await db.execute(sql`
      UPDATE graphile_worker._private_jobs
      SET locked_at = now() - interval '5 minutes', locked_by = 'live-worker'
      WHERE id = ${freshId}
    `);

    const released = await releaseStaleJobLocks(pool, now);
    expect(released).toBe(1);

    const rows = await db.execute(sql`
      SELECT id, locked_by, locked_at IS NULL AS unlocked
      FROM graphile_worker._private_jobs
      WHERE id IN (${staleId}, ${freshId})
      ORDER BY id
    `);
    // The stale row is fully released (locked_by nulled by the sweep); the
    // fresh row keeps its lock untouched.
    expect(rows.rows).toEqual([
      { id: staleId, locked_by: null, unlocked: true },
      { id: freshId, locked_by: "live-worker", unlocked: false },
    ]);

    // Cleanup: the released job is now visible to the live runner's poll —
    // remove both synthetic rows so they never execute.
    await db.execute(sql`
      DELETE FROM graphile_worker._private_jobs WHERE id IN (${staleId}, ${freshId})
    `);
  }, 30_000);

  it("lets an in-flight job finish before stopping (graceful shutdown path)", async () => {
    // Runs last. The shared runner takes the job, then stop() must wait for
    // the in-flight handler (what SIGTERM triggers in worker.ts) instead of
    // dropping it.
    await db.transaction(async (tx) => {
      await jobs.enqueue(tx, "test.slow", { tag: "slow" });
    });

    await waitFor("slow job to start (locked)", async () => {
      const rows = await db.execute(sql`
        SELECT 1 FROM graphile_worker.jobs
        WHERE task_identifier = 'test.slow' AND locked_at IS NOT NULL
      `);
      return rows.rows.length === 1;
    });

    await runner.stop();
    await runner.promise;

    // The handler had 800ms of work in flight; stop() must have waited.
    expect(await eventCount("slow")).toBe(1);
  }, 30_000);
});
