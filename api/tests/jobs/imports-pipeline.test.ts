import { PostgreSqlContainer } from "@testcontainers/postgresql";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { eq, sql } from "drizzle-orm";
import { run, type Runner } from "graphile-worker";
import { Client, type Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import * as schema from "../../src/db/schema/index.js";

type ClientDb = (typeof import("../../src/db/client.js"))["db"];
type CallAs = (typeof import("../harness/caller.js"))["callAs"];

let container: StartedPostgreSqlContainer;
let db: ClientDb;
let pool: Pool;
let runner: Runner;
let listener: Client;
let jobs: typeof import("../../src/jobs/index.js");
let state: typeof import("../../src/domain/jobs/state.js");
let callAs: CallAs;
let makeUser: (typeof import("../harness/factories.js"))["makeUser"];
let sequence = 0;

interface WireEvent {
  event: {
    type: string;
    jobId?: string;
    status?: string;
    step?: string | null;
  };
}
const events: WireEvent[] = [];
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(description: string, condition: () => Promise<boolean>) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${description}`);
}

const email = (prefix: string) =>
  `${prefix}-${Date.now()}-${sequence++}@example.com`;

async function insertUser(prefix = "pipeline") {
  const [user] = await db
    .insert(schema.users)
    .values({
      email: email(prefix),
      passwordHash: "hash",
      displayName: "Pipeline",
    })
    .returning();
  return user;
}

async function insertJob(
  overrides: Partial<typeof schema.importJobs.$inferInsert> = {},
) {
  const owner = await insertUser();
  const [job] = await db
    .insert(schema.importJobs)
    .values({
      createdByUserId: owner.id,
      inputKind: "url",
      inputRef: "https://example.com/recipe",
      ...overrides,
    })
    .returning();
  return job;
}

async function readJob(id: string) {
  const [job] = await db
    .select()
    .from(schema.importJobs)
    .where(eq(schema.importJobs.id, id));
  return job;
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
  await import("../../src/jobs/tasks/index.js");
  ({ callAs } = await import("../harness/caller.js"));
  ({ makeUser } = await import("../harness/factories.js"));

  runner = await run({
    pgPool: pool,
    concurrency: 2,
    pollInterval: 100,
    noHandleSignals: true,
    taskList: jobs.taskList(),
  });
  const { EVENT_CHANNEL } = await import("../../src/notifications/bus.js");
  listener = new Client({ connectionString: process.env.DATABASE_URL });
  await listener.connect();
  await listener.query(`LISTEN ${EVENT_CHANNEL}`);
  listener.on("notification", (message) => {
    if (message.payload === undefined) return;
    try {
      events.push(JSON.parse(message.payload) as WireEvent);
    } catch {
      // Ignore malformed external notifications.
    }
  });
}, 180_000);

afterAll(async () => {
  await listener.end();
  await runner.stop().catch(() => {});
  await pool.end();
  await container.stop();
}, 60_000);

describe("worker pipeline contracts", () => {
  it("chains separate tasks to review with one attempt and committed events", async () => {
    const owner = await insertUser();
    const [recipe] = await db
      .insert(schema.recipes)
      .values({ title: "Pipeline recipe", importedByUserId: owner.id })
      .returning();
    const job = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(schema.importJobs)
        .values({
          createdByUserId: owner.id,
          inputKind: "text",
          readerText: "bigos",
          recipeId: recipe.id,
          step: "translate",
          // The real translate step (2dn.5) would call a model for this job
          // (translate defaults to true, recipe language is null); this test
          // exercises chaining machinery only, so take the skip path.
          translate: false,
        })
        .returning();
      await jobs.enqueue(tx, "imports.translate", { importJobId: created.id });
      return created;
    });

    await waitFor(
      "pipeline to reach review",
      async () => (await readJob(job.id)).status === "needs_review",
    );
    expect(await readJob(job.id)).toMatchObject({
      status: "needs_review",
      step: "dedupe",
      attempts: 1,
    });
    await waitFor("review event", async () =>
      events.some(
        ({ event }) =>
          event.jobId === job.id &&
          event.status === "needs_review" &&
          event.step === "dedupe",
      ),
    );
  }, 60_000);

  it("rolls back the state transition and queued task together", async () => {
    const job = await insertJob({ status: "queued", step: "ingest" });
    await db
      .transaction(async (tx) => {
        await state.chain(tx, job.id, "fetch", { importJobId: job.id });
        throw new Error("persist failed");
      })
      .catch(() => {});
    expect(await readJob(job.id)).toMatchObject({
      status: "queued",
      step: "ingest",
      attempts: 0,
    });
    const queued = await db.execute(sql`
      select count(*)::int as count from graphile_worker.jobs
      where task_identifier = 'imports.fetch'
    `);
    expect(queued.rows[0].count).toBe(0);
  });

  it("re-enters a failed terminal step and completes it on the second attempt", async () => {
    const owner = await makeUser(db, { email: email("retry") });
    const job = await insertJob({
      createdByUserId: owner.id,
      status: "failed",
      step: "dedupe",
      lastError: "dedupe failed",
      attempts: 1,
    });
    await callAs(owner, db).jobs.retry({ id: job.id });
    expect(await readJob(job.id)).toMatchObject({
      status: "queued",
      step: "dedupe",
      lastError: null,
      attempts: 1,
    });
    await waitFor(
      "terminal retry to finish",
      async () => (await readJob(job.id)).status === "needs_review",
    );
    expect(await readJob(job.id)).toMatchObject({
      status: "needs_review",
      step: "dedupe",
      attempts: 2,
    });
  }, 60_000);
});
