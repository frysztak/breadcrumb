import { fileURLToPath } from "node:url";

import { PostgreSqlContainer } from "@testcontainers/postgresql";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import * as schema from "../../../src/db/schema/index.js";
import { AppError } from "../../../src/errors.js";
/** The client db type (with $client) — advance() accepts Db | DbTx. */
type ClientDb = (typeof import("../../../src/db/client.js"))["db"];

/**
 * breadcrumb-raz.13 acceptance, state-machine side (domain/jobs/state.ts).
 *
 * Two layers:
 *
 *  1. the PURE transition table — every (from, to) pair in the 5×5 grid is
 *     asserted legal or rejected, including EVERY rejected transition (the
 *     issue's explicit ask), and rejections throw CONFLICT AppError;
 *  2. advance() against a real Postgres — an illegal transition throws and
 *     writes nothing; attempts increments once per RUN ENTRY (queued ->
 *     running or a retried failed -> queued -> running), never on the
 *     running -> running step advances in between; step/last_error follow
 *     the give/keep/clear contract; unknown ids throw NOT_FOUND.
 *
 * The worker-side chaining (chain(), the pipeline tasks, retry re-enqueue)
 * lives in tests/jobs/imports-pipeline.test.ts — it needs graphile-worker's
 * schema and a live runner, which this file deliberately does not.
 */

let container: StartedPostgreSqlContainer;
let db: ClientDb;
let pool: Pool;
let state: typeof import("../../../src/domain/jobs/state.js");

beforeAll(async () => {
  container = await new PostgreSqlContainer(
    "tensorchord/vchord-postgres:pg18-v1.1.1",
  ).start();

  process.env.DATABASE_URL = container.getConnectionUri();
  ({ db, pool } = await import("../../../src/db/client.js"));
  await migrate(db, {
    migrationsFolder: fileURLToPath(
      new URL("../../../src/db/migrations", import.meta.url),
    ),
  });
  state = await import("../../../src/domain/jobs/state.js");
}, 180_000);

afterAll(async () => {
  await pool.end();
  await container.stop();
}, 60_000);

let userSeq = 0;
/** Unique email per call — this file has its own container (no per-test
 * rollback), so fixed emails would collide across tests. */
function uniqueEmail(prefix: string): string {
  userSeq += 1;
  return `${prefix}-${Date.now()}-${userSeq}@example.com`;
}

async function insertUser(prefix = "jobs") {
  const [row] = await db
    .insert(schema.users)
    .values({ email: uniqueEmail(prefix), passwordHash: "h", displayName: "Jobs" })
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
    .where(eq(schema.importJobs.id, id));
  return row!;
}

describe("transition table (pure, every pair)", () => {
  // The status union is exported by state.ts too, but the module is only
  // available inside it()s — after beforeAll).
  const STATUSES = [
    "queued",
    "running",
    "needs_review",
    "failed",
    "done",
    "duplicate",
  ] as const;
  // The one source of truth for legality, mirroring state.ts's table.
  const LEGAL: Record<(typeof STATUSES)[number], readonly string[]> = {
    // queued -> failed is the CANCEL path (capture.cancel, 2dn.1) and the
    // upload route's video fail-fast.
    queued: ["running", "failed"],
    running: ["running", "needs_review", "failed", "done", "duplicate"],
    failed: ["queued"],
    needs_review: ["done", "failed"],
    done: [],
    duplicate: [],
  };

  it("allows exactly the legal transitions and rejects every other pair", () => {
    for (const from of STATUSES) {
      for (const to of STATUSES) {
        const expected = LEGAL[from].includes(to);
        expect(
          state.canTransition(from, to),
          `${from} -> ${to}`,
        ).toBe(expected);
        if (expected) {
          expect(() => state.assertTransition(from, to)).not.toThrow();
        } else {
          expect(
            () => state.assertTransition(from, to),
            `${from} -> ${to} must throw`,
          ).toThrow(AppError);
        }
      }
    }
  });

  it("every rejected transition throws a CONFLICT AppError", () => {
    for (const from of STATUSES) {
      for (const to of STATUSES) {
        if (LEGAL[from].includes(to)) continue;
        try {
          state.assertTransition(from, to);
          throw new Error(`expected ${from} -> ${to} to throw`);
        } catch (err) {
          if (err instanceof Error && err.message.includes("expected")) {
            throw err;
          }
          expect(err).toBeInstanceOf(AppError);
          expect((err as AppError).appCode).toBe("CONFLICT");
        }
      }
    }
  });

  it("allows running -> duplicate as a terminal URL-dedupe outcome", () => {
    expect(state.canTransition("running", "duplicate")).toBe(true);
    expect(state.canTransition("duplicate", "running")).toBe(false);
  });

  it("the acceptance example done -> running is rejected", () => {
    expect(state.canTransition("done", "running")).toBe(false);
    expect(() => state.assertTransition("done", "running")).toThrow(
      /illegal import job transition: done -> running/,
    );
  });
});

describe("advance() against Postgres", () => {
  it("queued -> running sets the step and increments attempts to 1", async () => {
    const job = await insertJob({ step: "ingest" });

    const updated = await state.advance(db, job.id, {
      status: "running",
      step: "ingest",
    });
    expect(updated.status).toBe("running");
    expect(updated.step).toBe("ingest");
    expect(updated.attempts).toBe(1);

    const row = await readJob(job.id);
    expect(row).toMatchObject({ status: "running", step: "ingest", attempts: 1 });
  });

  it("attempts increments once per run entry, never per step", async () => {
    const job = await insertJob({ step: "ingest" });

    await state.advance(db, job.id, { status: "running", step: "ingest" }); // 1st run entry
    await state.advance(db, job.id, { status: "running", step: "fetch" }); // step advance — no bump
    await state.advance(db, job.id, { status: "failed", error: "boom" }); // no bump
    await state.advance(db, job.id, { status: "queued" }); // retry — no bump
    await state.advance(db, job.id, { status: "running", step: "fetch" }); // 2nd run entry

    const row = await readJob(job.id);
    expect(row.attempts).toBe(2);
  });

  it("walks the whole legal pipeline including the review-screen transitions", async () => {
    const job = await insertJob();
    await state.advance(db, job.id, { status: "running", step: "ingest" });
    await state.advance(db, job.id, { status: "running", step: "fetch" });
    await state.advance(db, job.id, { status: "needs_review" });
    await state.advance(db, job.id, { status: "done" });
    expect((await readJob(job.id)).status).toBe("done");

    // And the review screen's other door: reject -> failed.
    const job2 = await insertJob();
    await state.advance(db, job2.id, { status: "running", step: "dedupe" });
    await state.advance(db, job2.id, { status: "needs_review" });
    await state.advance(db, job2.id, { status: "failed", error: "user rejected it" });
    expect((await readJob(job2.id)).lastError).toBe("user rejected it");
  });

  it("keeps step when not given; sets and clears last_error on demand", async () => {
    const job = await insertJob({ step: "structure" });

    // queued -> running keeps the step (advance doesn't clobber it).
    await state.advance(db, job.id, { status: "running" });
    await state.advance(db, job.id, { status: "failed", error: "schema violation" });
    let row = await readJob(job.id);
    expect(row).toMatchObject({ step: "structure", lastError: "schema violation" });

    // Retry clears the user-visible error; the step survives to be re-run.
    await state.advance(db, job.id, { status: "queued", error: null });
    row = await readJob(job.id);
    expect(row).toMatchObject({ step: "structure", lastError: null });
  });

  it("rejects an illegal transition and writes nothing (done -> running)", async () => {
    const job = await insertJob({ status: "done", step: "dedupe", attempts: 1 });

    await expect(
      state.advance(db, job.id, { status: "running", step: "dedupe" }),
    ).rejects.toMatchObject({ appCode: "CONFLICT" });

    const row = await readJob(job.id);
    expect(row).toMatchObject({
      status: "done",
      step: "dedupe",
      attempts: 1,
      lastError: null,
    });
  });

  it("throws NOT_FOUND for an unknown job id", async () => {
    await expect(
      state.advance(db, "00000000-0000-4000-8000-000000000000", {
        status: "running",
      }),
    ).rejects.toMatchObject({ appCode: "NOT_FOUND" });
  });
});
