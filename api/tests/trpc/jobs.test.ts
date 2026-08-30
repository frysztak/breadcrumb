import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import * as schema from "../../src/db/schema/index.js";
import { useRollback, useTestDb, type Db } from "../harness/db.js";
import {
  installGraphileWorkerSchema,
  registerImportTasks,
} from "../harness/queue.js";

/**
 * breadcrumb-raz.13 acceptance, router side (trpc/routers/jobs.ts). All jobs
 * procedures are protected; exercised through the in-process tRPC caller
 * (raz.27 helper) against the shared harness container.
 *
 * Coverage:
 *  - list: own jobs newest first, exact projection, dismissed jobs hidden,
 *    status filter, cursor pagination, { all: true } admin escape hatch
 *  - byId: ownership enforced — another user's job id is NOT_FOUND
 *  - retry: only failed jobs; resets to queued on the failed step, clears
 *    last_error, re-enqueues that step's task; non-failed / step-less ->
 *    CONFLICT
 *  - dismiss: only failed/done; hides from list, row survives; non-owner ->
 *    NOT_FOUND
 *
 * graphile_worker schema is installed here (retry enqueues through it) using
 * a private throwaway pool — the harness's runMigrations cannot run (see
 * foods.test.ts for the deadlock note).
 */

useRollback();

type CallAs = (typeof import("../harness/caller.js"))["callAs"];

let db: Db;
let caller: ReturnType<CallAs>;
let adminCaller: ReturnType<CallAs>;
let user: NonNullable<import("../../src/context.js").Context["user"]>;
let otherUser: NonNullable<import("../../src/context.js").Context["user"]>;
let admin: NonNullable<import("../../src/context.js").Context["user"]>;
let makeUser: (typeof import("../harness/factories.js"))["makeUser"];

const BASE = new Date("2026-01-01T00:00:00.000Z");

let seq = 0;
/** Fresh email per call (the per-test rollback also resets rows, but emails
 * must not collide across the shared container's other files). */
function makeJobInput(userId: string) {
  seq += 1;
  return {
    createdByUserId: userId,
    inputKind: "url" as const,
    inputRef: `https://example.com/recipe-${seq}`,
  };
}

async function insertJob(
  userId: string,
  overrides: Partial<typeof schema.importJobs.$inferInsert> = {},
) {
  const [row] = await db
    .insert(schema.importJobs)
    .values({ ...makeJobInput(userId), ...overrides })
    .returning();
  return row!;
}

/** How many graphile jobs exist for a task — the queue side of "re-enqueues". */
async function enqueuedCount(task: string): Promise<number> {
  const rows = await db.execute(
    sql`select count(*)::int as n from graphile_worker.jobs where task_identifier = ${task}`,
  );
  return rows.rows[0].n as number;
}

beforeAll(async () => {
  ({ db } = await useTestDb());
  // graphile_worker schema + task registry for the retry enqueue (shared
  // helper — see harness/queue.ts for the deadlock note).
  await installGraphileWorkerSchema();
  await registerImportTasks();

  const { callAs } = await import("../harness/caller.js");
  const factories = await import("../harness/factories.js");
  ({ makeUser } = factories);
  user = await makeUser(db, { email: "jobs-user@example.com" });
  otherUser = await makeUser(db, { email: "jobs-other@example.com" });
  admin = await makeUser(db, {
    email: "jobs-admin@example.com",
    role: "admin",
  });
  caller = callAs(user, db);
  adminCaller = callAs(admin, db);
}, 180_000);

describe("jobs.list (import inbox)", () => {
  beforeEach(async () => {
    await insertJob(user.id, { createdAt: BASE });
    await insertJob(user.id, {
      createdAt: new Date(BASE.getTime() + 60_000),
    });
    await insertJob(user.id, {
      createdAt: new Date(BASE.getTime() + 120_000),
      status: "failed",
      step: "match_foods",
      lastError: "could not match foods",
    });
    // Someone else's job — must never appear in the caller's inbox.
    await insertJob(otherUser.id, {
      createdAt: new Date(BASE.getTime() + 180_000),
    });
  });

  it("returns the caller's own jobs newest first with the exact projection", async () => {
    const { items, nextCursor } = await caller.jobs.list({});
    expect(nextCursor).toBeNull();
    expect(items.map((i) => i.createdAt.toISOString())).toEqual([
      new Date(BASE.getTime() + 120_000).toISOString(),
      new Date(BASE.getTime() + 60_000).toISOString(),
      BASE.toISOString(),
    ]);
    // Projection is the inbox contract — step is the stable identifier,
    // lastError the prose — plus the admin-panel additions (breadcrumb-2s3
    // G2: attempts/translate/extractionPath/dismissedAt/createdByUserId),
    // which are additive and shared with admin.jobs.
    expect(items[0]).toEqual({
      id: expect.any(String),
      createdByUserId: user.id,
      inputKind: "url",
      inputRef: expect.stringMatching(/^https:\/\/example\.com\/recipe-/),
      blobId: null,
      status: "failed",
      step: "match_foods",
      attempts: 0,
      lastError: "could not match foods",
      recipeId: null,
      translate: true,
      extractionPath: null,
      dismissedAt: null,
      // Screen 2a's "{when} · {by}" column — the creator's display name
      // rides along on the list projection.
      createdBy: "Test User",
      createdAt: new Date(BASE.getTime() + 120_000),
      updatedAt: expect.any(Date),
    });
    // No other user's job leaked in.
    expect(items).toHaveLength(3);
  });

  it("filters by status", async () => {
    const { items } = await caller.jobs.list({ status: "failed" });
    expect(items).toHaveLength(1);
    expect(items[0]!.status).toBe("failed");
    expect(items[0]!.step).toBe("match_foods");
  });

  it("counts only the caller's visible jobs needing review", async () => {
    await insertJob(user.id, { status: "needs_review" });
    await insertJob(user.id, {
      status: "needs_review",
      dismissedAt: new Date(),
    });
    await insertJob(otherUser.id, { status: "needs_review" });

    await expect(caller.jobs.needsReviewCount()).resolves.toBe(1);
  });

  it("paginates with a stable cursor (newest first, gapless)", async () => {
    const page1 = await caller.jobs.list({ limit: 2 });
    expect(page1.items).toHaveLength(2);
    expect(page1.items[0]!.createdAt.toISOString()).toBe(
      new Date(BASE.getTime() + 120_000).toISOString(),
    );
    expect(page1.nextCursor).not.toBeNull();

    // Page 2 resumes AFTER the cursor row (the last item of page 1), so
    // only the oldest job remains.
    const page2 = await caller.jobs.list({
      cursor: page1.nextCursor!,
      limit: 2,
    });
    expect(page2.items.map((i) => i.createdAt.toISOString())).toEqual([
      BASE.toISOString(),
    ]);
    expect(page2.nextCursor).toBeNull();
  });

  it("hides dismissed jobs", async () => {
    const failed = await insertJob(user.id, {
      status: "failed",
      step: "fetch",
      dismissedAt: new Date(),
    });
    const { items } = await caller.jobs.list({});
    expect(items.map((i) => i.id)).not.toContain(failed.id);
    // The row still exists for history (dismiss is a hide flag, not a delete).
    const [row] = await db
      .select({ id: schema.importJobs.id })
      .from(schema.importJobs)
      .where(eq(schema.importJobs.id, failed.id));
    expect(row).toBeDefined();
  });

  it("ignores { all: true } for non-admins; admins see every user's jobs only with it", async () => {
    // The admin's own job (the beforeEach creates user/other jobs only).
    await insertJob(admin.id, {
      createdAt: new Date(BASE.getTime() + 240_000),
    });

    const nonAdminAll = await caller.jobs.list({ all: true });
    expect(nonAdminAll.items).toHaveLength(3); // own jobs only — flag ignored

    const adminDefault = await adminCaller.jobs.list({});
    expect(adminDefault.items).toHaveLength(1); // own jobs only

    const adminAll = await adminCaller.jobs.list({ all: true });
    expect(adminAll.items).toHaveLength(5); // user(3) + other(1) + admin(1)
    // Newest first across every user: the admin's own job leads.
    expect(adminAll.items[0]!.createdAt.toISOString()).toBe(
      new Date(BASE.getTime() + 240_000).toISOString(),
    );
  });
});

describe("jobs.byId", () => {
  it("returns the caller's own job and pasted reader text", async () => {
    const job = await insertJob(user.id, {
      inputKind: "text",
      inputRef: null,
      readerText: "Original pasted recipe text",
      step: "translate",
    });
    const result = await caller.jobs.byId({ id: job.id });
    expect(result).toMatchObject({
      id: job.id,
      step: "translate",
      readerText: "Original pasted recipe text",
    });
  });

  it("a user cannot read another user's job by id (NOT_FOUND, not a leak)", async () => {
    const foreign = await insertJob(otherUser.id, { status: "done" });
    await expect(caller.jobs.byId({ id: foreign.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("admins can read any job by id", async () => {
    const foreign = await insertJob(otherUser.id, { status: "done" });
    const result = await adminCaller.jobs.byId({ id: foreign.id });
    expect(result.id).toBe(foreign.id);
  });
});

describe("jobs.retry", () => {
  it("re-queues a failed job on its failed step and re-enqueues the task", async () => {
    const job = await insertJob(user.id, {
      status: "failed",
      step: "match_foods",
      lastError: "could not match foods",
      attempts: 1,
    });

    const before = await enqueuedCount("imports.match_foods");
    const result = await caller.jobs.retry({ id: job.id });
    expect(result).toEqual({ ok: true });

    const [row] = await db
      .select()
      .from(schema.importJobs)
      .where(eq(schema.importJobs.id, job.id));
    expect(row).toMatchObject({
      status: "queued",
      step: "match_foods", // reset to the FAILED step, ready to re-run
      lastError: null, // retry wipes the stale error
    });

    expect(await enqueuedCount("imports.match_foods")).toBe(before + 1);
  });

  it("refuses to retry a job that is not failed", async () => {
    for (const status of [
      "queued",
      "running",
      "needs_review",
      "done",
    ] as const) {
      const job = await insertJob(user.id, { status });
      await expect(caller.jobs.retry({ id: job.id })).rejects.toMatchObject({
        code: "CONFLICT",
      });
    }
  });

  it("refuses to retry a failed job with no retryable step", async () => {
    const job = await insertJob(user.id, { status: "failed", step: null });
    await expect(caller.jobs.retry({ id: job.id })).rejects.toMatchObject({
      code: "CONFLICT",
    });
  });

  it("cannot retry another user's job", async () => {
    const foreign = await insertJob(otherUser.id, {
      status: "failed",
      step: "fetch",
    });
    await expect(caller.jobs.retry({ id: foreign.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("retrying a dismissed job brings it back to the inbox", async () => {
    // Regression: dismiss is a hide flag; re-activation must clear it or the
    // re-run stays invisible in list() forever.
    const job = await insertJob(user.id, {
      status: "failed",
      step: "fetch",
      lastError: "boom",
      dismissedAt: new Date(),
    });
    let { items } = await caller.jobs.list({});
    expect(items.map((i) => i.id)).not.toContain(job.id);

    await caller.jobs.retry({ id: job.id });

    const [row] = await db
      .select()
      .from(schema.importJobs)
      .where(eq(schema.importJobs.id, job.id));
    expect(row!.dismissedAt).toBeNull();
    ({ items } = await caller.jobs.list({}));
    expect(items.map((i) => i.id)).toContain(job.id);
  });
});

describe("admin.jobs queue timestamps", () => {
  it("normalizes raw SQL lock timestamps for list and detail", async () => {
    const job = await insertJob(user.id, { status: "running", step: "fetch" });
    const key = `import:${job.id}`;
    await db.execute(sql`
      select graphile_worker.add_job(
        'imports.fetch',
        ${JSON.stringify({ importJobId: job.id })}::json,
        NULL::text,
        NULL::timestamptz,
        5::int,
        ${key}::text,
        NULL::int
      )
    `);
    await db.execute(sql`
      update graphile_worker._private_jobs
      set locked_at = ${new Date("2020-01-01T00:00:00.000Z")}
      where key = ${key}
    `);

    const listed = await adminCaller.admin.jobs.list({ status: "running" });
    expect(listed.items.find((item) => item.id === job.id)).toMatchObject({
      id: job.id,
      wedged: true,
    });

    const detail = await adminCaller.admin.jobs.byId({ id: job.id });
    expect(detail).toMatchObject({ id: job.id, wedged: true });
    expect(detail.queueState?.lockedAt).toBeInstanceOf(Date);
  });
});

describe("jobs.dismiss", () => {
  it("hides a failed, done, or duplicate job from the inbox, keeping the row", async () => {
    for (const status of ["failed", "done", "duplicate"] as const) {
      const job = await insertJob(user.id, { status, step: "dedupe" });
      await expect(caller.jobs.dismiss({ id: job.id })).resolves.toEqual({
        ok: true,
      });

      const [row] = await db
        .select()
        .from(schema.importJobs)
        .where(eq(schema.importJobs.id, job.id));
      expect(row!.dismissedAt).not.toBeNull();

      const { items } = await caller.jobs.list({});
      expect(items.map((i) => i.id)).not.toContain(job.id);
      // Still readable by id — dismissed is hidden from the inbox, not gone.
      await expect(caller.jobs.byId({ id: job.id })).resolves.toMatchObject({
        id: job.id,
      });
    }
  });

  it("refuses to dismiss a job that is still moving or awaiting review", async () => {
    for (const status of ["queued", "running", "needs_review"] as const) {
      const job = await insertJob(user.id, { status });
      await expect(caller.jobs.dismiss({ id: job.id })).rejects.toMatchObject({
        code: "CONFLICT",
      });
    }
  });

  it("cannot dismiss another user's job", async () => {
    const foreign = await insertJob(otherUser.id, { status: "failed" });
    await expect(caller.jobs.dismiss({ id: foreign.id })).rejects.toMatchObject(
      {
        code: "NOT_FOUND",
      },
    );
  });
});
