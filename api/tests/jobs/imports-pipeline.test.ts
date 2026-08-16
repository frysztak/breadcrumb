import { fileURLToPath } from "node:url";

import { PostgreSqlContainer } from "@testcontainers/postgresql";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { eq, sql } from "drizzle-orm";
import type { Runner } from "graphile-worker";
import { run } from "graphile-worker";
import type { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import * as schema from "../../src/db/schema/index.js";
/** The client db type (with $client) — caller/state accept Db | DbTx. */
type ClientDb = (typeof import("../../src/db/client.js"))["db"];

/**
 * breadcrumb-raz.13 acceptance, worker side. Starts a throwaway
 * vchord-postgres container, applies the FULL migration chain (drizzle +
 * graphile_worker installer), registers the real import pipeline tasks
 * (jobs/tasks/imports.ts — the foundation stubs), and runs a live
 * graphile-worker runner. Covers:
 *
 *  - the capture pipeline chains job row -> task -> job row -> next task all
 *    the way ingest .. dedupe -> needs_review, with attempts == 1 for the
 *    whole run and job_status events reaching a real LISTEN connection
 *  - chain() is transactional: a rolled-back step advances nothing and
 *    schedules nothing (T6 — the job can never sit at a step with no work)
 *  - jobs.retry (exercised through the real tRPC caller) re-queues a failed
 *    job at the failed step, the worker picks it up, and attempts becomes 2
 *  - grep-assert: product code (everything outside the queue interface,
 *    the worker entrypoint and the migration installer) contains ZERO
 *    references to the graphile_worker.* tables
 *
 * The module-level db/client.js and the jobs/tasks modules read DATABASE_URL
 * at import, so they are dynamic-imported AFTER the container URL is set —
 * same pattern as tests/jobs/index.test.ts. The runner runs with
 * noHandleSignals so vitest's own signal handling is never hijacked.
 */

let container: StartedPostgreSqlContainer;
let db: ClientDb;
let pool: Pool;
let runner: Runner;
let listener: Client;
let jobs: typeof import("../../src/jobs/index.js");
let state: typeof import("../../src/domain/jobs/state.js");
let callAs: (typeof import("../harness/caller.js"))["callAs"];
let makeUser: (typeof import("../harness/factories.js"))["makeUser"];
let EVENT_CHANNEL: string;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let userSeq = 0;
/** Unique email per call — this file has its own container (no per-test
 * rollback), so fixed emails would collide across tests. */
function uniqueEmail(prefix: string): string {
  userSeq += 1;
  return `${prefix}-${Date.now()}-${userSeq}@example.com`;
}

/** Polls until `fn` is truthy or `timeoutMs` elapses. */
async function waitFor(
  desc: string,
  fn: () => Promise<boolean>,
  timeoutMs = 20_000,
  intervalMs = 100,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await sleep(intervalMs);
  }
  throw new Error(`timed out waiting for: ${desc}`);
}

/** Wire events as received by the LISTEN client (pg_notify delivers on
 * commit, so this is exactly what the API's event bridge would see). */
interface WireEvent {
  userId: string;
  event: {
    type: string;
    jobId?: string;
    status?: string;
    step?: string | null;
  };
}

/** Events accumulated since the listener started, keyed for filtering. */
const received: WireEvent[] = [];
const jobStatusEvents = (jobId: string) =>
  received.filter(
    (w) => w.event.type === "job_status" && w.event.jobId === jobId,
  );

async function enqueuedCount(task: string): Promise<number> {
  const rows = await db.execute(
    sql`select count(*)::int as n from graphile_worker.jobs where task_identifier = ${task}`,
  );
  return rows.rows[0].n as number;
}

async function insertUser(prefix = "pipeline") {
  const [row] = await db
    .insert(schema.users)
    .values({ email: uniqueEmail(prefix), passwordHash: "h", displayName: "Pipeline" })
    .returning({ id: schema.users.id });
  return row!;
}

async function insertJob(
  overrides: Partial<typeof schema.importJobs.$inferInsert> = {},
) {
  const user = await insertUser();
  const [row] = await db
    .insert(schema.importJobs)
    .values({
      createdByUserId: user.id,
      inputKind: "url",
      inputRef: "https://example.com/recipe",
      ...overrides,
    })
    .returning();
  return row!;
}

async function readJob(id: string) {
  const [row] = await db
    .select()
    .from(schema.importJobs)
    .where(eq(schema.importJobs.id, id))
    .limit(1);
  return row!;
}

beforeAll(async () => {
  container = await new PostgreSqlContainer(
    "tensorchord/vchord-postgres:pg18-v1.1.1",
  ).start();

  process.env.DATABASE_URL = container.getConnectionUri();
  ({ db, pool } = await import("../../src/db/client.js"));
  const { runMigrations } = await import("../../src/db/migrate.js");
  await runMigrations();

  jobs = await import("../../src/jobs/index.js");
  state = await import("../../src/domain/jobs/state.js");
  await import("../../src/jobs/tasks/index.js"); // registers the import pipeline tasks
  const bus = await import("../../src/notifications/bus.js");
  EVENT_CHANNEL = bus.EVENT_CHANNEL;
  const { callAs: callAsFn } = await import("../harness/caller.js");
  const factories = await import("../harness/factories.js");
  callAs = callAsFn;
  makeUser = factories.makeUser;

  runner = await run({
    pgPool: pool,
    concurrency: 2,
    pollInterval: 100,
    noHandleSignals: true,
    taskList: jobs.taskList(),
  });

  // A dedicated LISTEN connection (never from the shared pool — the same
  // constraint the API's bridge obeys) captures job_status events the
  // worker publishes inside its task transactions.
  const { Client } = await import("pg");
  listener = new Client({ connectionString: process.env.DATABASE_URL });
  await listener.connect();
  await listener.query(`LISTEN ${EVENT_CHANNEL}`);
  listener.on("notification", (msg) => {
    if (msg.channel !== EVENT_CHANNEL || msg.payload === undefined) return;
    try {
      received.push(JSON.parse(msg.payload) as WireEvent);
    } catch {
      // Ignore malformed wire payloads in tests.
    }
  });
}, 180_000);

afterAll(async () => {
  await listener.end();
  await runner.stop().catch(() => {});
  await pool.end();
  await container.stop();
}, 60_000);

describe("import pipeline chaining (breadcrumb-raz.13)", () => {
  it(
    "chains ingest .. dedupe -> needs_review as separate tasks, attempts == 1, events on the wire",
    async () => {
      // Start at translate: this regression suite proves queue chaining and
      // retries, while structure's source/model behavior is covered by its
      // dedicated task tests. Avoid coupling the foundation suite to an LLM.
      const user = await insertUser();
      const [recipe] = await db
        .insert(schema.recipes)
        .values({ title: "Pipeline recipe", importedByUserId: user.id })
        .returning({ id: schema.recipes.id });
      const job = await db.transaction(async (tx) => {
        const [row] = await tx
          .insert(schema.importJobs)
          .values({
            createdByUserId: user.id,
            inputKind: "text",
            readerText: "bigos\n2 kg kapusty\nkiełbasa\nposzatkuj, podsmaż, duś",
            recipeId: recipe!.id,
            step: "translate",
          })
          .returning();
        await jobs.enqueue(tx, "imports.translate", { importJobId: row!.id });
        return row!;
      });

      await waitFor(
        "job to finish the pipeline at needs_review",
        async () => (await readJob(job.id)).status === "needs_review",
      );

      const row = await readJob(job.id);
      // The chain stopped at the terminal step (dedupe) and the job waits in
      // the review screen. attempts counts the ONE run entry, not the 9
      // steps (acceptance: "once per run entry, not per step").
      expect(row).toMatchObject({ status: "needs_review", step: "dedupe", attempts: 1 });

      // The worker published a job_status event on every advance; the LAST
      // one (needs_review) proves the event travels the real wire
      // (pg_notify -> LISTEN) with the stable step identifier.
      await waitFor(
        "job_status needs_review event on the LISTEN wire",
        async () =>
          jobStatusEvents(job.id).some((w) => w.event.status === "needs_review"),
      );
      const last = jobStatusEvents(job.id).find(
        (w) => w.event.status === "needs_review",
      );
      expect(last?.event).toMatchObject({
        type: "job_status",
        jobId: job.id,
        status: "needs_review",
        step: "dedupe",
      });
      expect(last?.userId).toBeDefined();
    },
    60_000,
  );

  it("chain() is transactional: a rolled-back step advances nothing and schedules nothing", async () => {
    const job = await insertJob({ status: "queued", step: "ingest" });

    await db
      .transaction(async (tx) => {
        await state.chain(tx, job.id, "fetch", { importJobId: job.id });
        throw new Error("boom — output persist failed");
      })
      .catch(() => {});

    const row = await readJob(job.id);
    expect(row).toMatchObject({ status: "queued", step: "ingest", attempts: 0 });
    // No dangling task: the job row and its work commit together or not at all.
    expect(await enqueuedCount("imports.fetch")).toBe(0);
  });
});

describe("jobs.retry with a live worker (acceptance)", () => {
  it(
    "re-queues a failed job, the worker picks the failed step up again, attempts becomes 2",
    async () => {
      const user = await makeUser(db, { email: uniqueEmail("retry") });
      const caller = callAs(user, db);
      // Simulate a job that ran through ingest..match_foods and failed there:
      // the row is the source of truth (T6), so we write the failure state.
      // The draft recipe EXISTS (structure created it) but has no ingredient
      // lines yet — a legacy job retried after the parse step landed, which
      // makes match_foods skip and chain on instead of failing again.
      const [recipe] = await db
        .insert(schema.recipes)
        .values({ title: "Retry recipe", importedByUserId: user.id })
        .returning({ id: schema.recipes.id });
      const job = await insertJob({
        createdByUserId: user.id,
        recipeId: recipe!.id,
        status: "failed",
        step: "match_foods",
        lastError: "could not match foods",
        attempts: 1,
      });

      await caller.jobs.retry({ id: job.id });

      let row = await readJob(job.id);
      expect(row).toMatchObject({
        status: "queued",
        step: "match_foods",
        lastError: null,
        attempts: 1, // failed -> queued does not bump attempts
      });

      // The re-enqueued task is picked up and chains onward to the terminal
      // step. The re-entry into running is the SECOND run entry.
      await waitFor(
        "retried job to finish at needs_review",
        async () => (await readJob(job.id)).status === "needs_review",
      );
      row = await readJob(job.id);
      expect(row).toMatchObject({ status: "needs_review", step: "dedupe", attempts: 2 });
    },
    60_000,
  );

  it(
    "retries a job that failed at the TERMINAL step (dedupe): no CONFLICT, completes at needs_review",
    async () => {
      // Regression: retry leaves the job 'queued', and the terminal step's
      // handler must still complete it (advance to running, then
      // needs_review) instead of throwing queued -> needs_review inside the
      // worker task and permanently failing the retry.
      const user = await makeUser(db, { email: uniqueEmail("retry-dedupe") });
      const caller = callAs(user, db);
      const job = await insertJob({
        createdByUserId: user.id,
        status: "failed",
        step: "dedupe",
        lastError: "dedupe hit a deterministic failure",
        attempts: 1,
      });

      await caller.jobs.retry({ id: job.id });

      let row = await readJob(job.id);
      expect(row).toMatchObject({
        status: "queued",
        step: "dedupe",
        lastError: null,
        attempts: 1,
      });

      await waitFor(
        "retried terminal job to finish at needs_review",
        async () => (await readJob(job.id)).status === "needs_review",
      );
      row = await readJob(job.id);
      // The queued -> running re-entry is the second run entry.
      expect(row).toMatchObject({ status: "needs_review", step: "dedupe", attempts: 2 });
    },
    60_000,
  );
});

describe("no graphile_worker table references in product code", () => {
  it(
    "grep-assert: product code outside the queue boundary never mentions the queue's tables",
    async () => {
      // The queue library's internal schema is exactly what T6 says product
      // code must never read: src/jobs (our swappable interface), the worker
      // entrypoint, and the migration installer are the ONLY places the
      // identifier may appear. Everything else (domain, trpc, notifications,
      // http, storage, ai, ...) stays clean — verified here so a future
      // SELECT from graphile_worker.* fails CI instead of shipping.
      const { readdir, readFile } = await import("node:fs/promises");
      const { join, relative } = await import("node:path");
      const root = fileURLToPath(new URL("../../src", import.meta.url));
      const excluded = new Set([
        join(root, "jobs"), // the queue interface (raz.12) — add_job lives here
        join(root, "worker.ts"), // queue entrypoint
        join(root, "db", "migrate.ts"), // graphile-worker's own schema installer
      ]);
      const offenders: string[] = [];

      const walk = async (dir: string): Promise<void> => {
        for (const entry of await readdir(dir, { withFileTypes: true })) {
          const path = join(dir, entry.name);
          if (excluded.has(path)) continue;
          if (entry.isDirectory()) {
            await walk(path);
            continue;
          }
          if (!entry.name.endsWith(".ts")) continue;
          if ((await readFile(path, "utf8")).includes("graphile_worker")) {
            offenders.push(relative(root, path));
          }
        }
      };
      await walk(root);

      expect(offenders).toEqual([]);
    },
    30_000,
  );
});
