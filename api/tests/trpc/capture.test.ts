import { beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import * as schema from "../../src/db/schema/index.js";
import { normaliseUrl } from "../../src/domain/import/normalise-url.js";
import { useRollback, useTestDb, type Db } from "../harness/db.js";
import {
  enqueuedForJob,
  installGraphileWorkerSchema,
  registerImportTasks,
} from "../harness/queue.js";

/**
 * breadcrumb-2dn.1 capture ingest (trpc/routers/capture.ts). Driven through
 * the in-process tRPC caller (raz.27 helper) against the shared harness
 * container.
 *
 * Coverage:
 *  - fromUrl: creates the job row (url, step fetch, translate defaults true,
 *    carried when false) AND enqueues imports.fetch in the same transaction
 *    — the row and the queued task are committed atomically (rollback test
 *    below: no orphan job, no orphan task); malformed URLs -> BAD_REQUEST;
 *    ingest-time URL dedupe (2dn.18): an already-imported normalised URL
 *    closes the job as duplicate with NO task and returns the existing
 *    recipe
 *  - fromText: input_kind text, body persisted on reader_text, skips fetch
 *    (first task is imports.structure); empty/oversized text -> BAD_REQUEST
 *  - cancel: queued -> failed with a "cancelled" message; running /
 *    needs_review / done -> CONFLICT; another user's job -> NOT_FOUND
 *
 * graphile_worker schema is installed here (the enqueues go through it)
 * via the shared harness helper (harness/queue.ts).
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
let createCaptureJob: (typeof import("../../src/domain/capture/ingest.js"))["createCaptureJob"];

async function readJob(importJobId: string) {
  const [row] = await db
    .select()
    .from(schema.importJobs)
    .where(eq(schema.importJobs.id, importJobId));
  return row!;
}

/** Inserts a job row directly (not through capture) for cancel's
 * preconditions — queued/running/needs_review/done. */
async function insertJob(
  userId: string,
  overrides: Partial<typeof schema.importJobs.$inferInsert> = {},
) {
  const [row] = await db
    .insert(schema.importJobs)
    .values({
      createdByUserId: userId,
      inputKind: "url",
      inputRef: "https://example.com/recipe",
      ...overrides,
    })
    .returning();
  return row!;
}

/** A finished library copy as the pipeline-end dedupe leaves it: recipe +
 * source row with normalised_url set (the exact lookup key 2dn.18 reads). */
async function libraryCopy(ownerId: string, url: string) {
  const [recipeRow] = await db
    .insert(schema.recipes)
    .values({
      title: "Library copy",
      language: "en",
      state: "draft",
      importedByUserId: ownerId,
    })
    .returning();
  await db.insert(schema.sources).values({
    kind: "web",
    recipeId: recipeRow!.id,
    url,
    normalisedUrl: normaliseUrl(url),
  });
  return recipeRow!;
}

beforeAll(async () => {
  ({ db } = await useTestDb());
  // graphile_worker schema + task registry for the transactional enqueues
  // (shared helper — see harness/queue.ts for the deadlock note).
  await installGraphileWorkerSchema();
  await registerImportTasks();

  const { callAs } = await import("../harness/caller.js");
  const factories = await import("../harness/factories.js");
  ({ makeUser } = factories);
  ({ createCaptureJob } = await import("../../src/domain/capture/ingest.js"));
  user = await makeUser(db, { email: "capture-user@example.com" });
  otherUser = await makeUser(db, { email: "capture-other@example.com" });
  admin = await makeUser(db, {
    email: "capture-admin@example.com",
    role: "admin",
  });
  caller = callAs(user, db);
  adminCaller = callAs(admin, db);
}, 180_000);

describe("capture.fromUrl", () => {
  it("creates the job row and enqueues imports.fetch, returning the job id", async () => {
    const { importJobId } = await caller.capture.fromUrl({
      url: "https://example.com/recipes/onion-soup",
    });

    expect(importJobId).toEqual(expect.any(String));
    const row = await readJob(importJobId);
    expect(row).toMatchObject({
      createdByUserId: user.id,
      inputKind: "url",
      inputRef: "https://example.com/recipes/onion-soup",
      status: "queued",
      step: "fetch", // the task that was enqueued — retry re-enqueues this
      attempts: 0,
      translate: true, // DESIGN §3 default
    });

    // Exactly one queued task for THIS job, for the fetch step.
    expect(await enqueuedForJob(db, "imports.fetch", importJobId)).toBe(1);
    expect(await enqueuedForJob(db, "imports.structure", importJobId)).toBe(0);
  });

  it("routes an Instagram media URL to the video pipeline", async () => {
    const { importJobId } = await caller.capture.fromUrl({
      url: "https://www.instagram.com/chef/reels/ABC_123/?igsh=share",
    });

    expect(await readJob(importJobId)).toMatchObject({
      createdByUserId: user.id,
      inputKind: "video",
      inputRef: "https://www.instagram.com/chef/reels/ABC_123/?igsh=share",
      status: "queued",
      step: "video_fetch",
      attempts: 0,
    });
    expect(await enqueuedForJob(db, "imports.video_fetch", importJobId)).toBe(
      1,
    );
    expect(await enqueuedForJob(db, "imports.fetch", importJobId)).toBe(0);
  });

  it("routes a YouTube video URL to the video pipeline", async () => {
    const { importJobId } = await caller.capture.fromUrl({
      url: "https://youtu.be/dQw4w9WgXcQ?si=share-token",
    });

    expect(await readJob(importJobId)).toMatchObject({
      createdByUserId: user.id,
      inputKind: "video",
      inputRef: "https://youtu.be/dQw4w9WgXcQ?si=share-token",
      status: "queued",
      step: "video_fetch",
      attempts: 0,
    });
    expect(await enqueuedForJob(db, "imports.video_fetch", importJobId)).toBe(
      1,
    );
    expect(await enqueuedForJob(db, "imports.fetch", importJobId)).toBe(0);
  });

  it("carries an explicit translate=false on the job row", async () => {
    const { importJobId } = await caller.capture.fromUrl({
      url: "https://example.com/recipes/no-translate",
      translate: false,
    });
    expect((await readJob(importJobId)).translate).toBe(false);
  });

  it("rejects a malformed URL with BAD_REQUEST and creates nothing", async () => {
    await expect(
      caller.capture.fromUrl({ url: "not a url" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const rows = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(schema.importJobs);
    expect(rows[0]!.n).toBe(0);
  });

  it("rejects non-http(s) URL schemes (SSRF guard)", async () => {
    // zod's .url() accepts any WHATWG-constructible URL — file://, ftp://,
    // data:, javascript: all pass. The fetch step will make outbound
    // requests from this field, so only http(s) may reach it.
    for (const url of [
      "file:///etc/passwd",
      "ftp://example.com/recipe.pdf",
      "data:text/html,<h1>hi</h1>",
      "javascript:alert(1)",
    ]) {
      await expect(caller.capture.fromUrl({ url }), url).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
    }
  });
});

describe("capture.fromUrl ingest-time dedupe (2dn.18)", () => {
  it("short-circuits an already-imported URL: duplicate job, no task, existing recipe returned", async () => {
    const existing = await libraryCopy(
      user.id,
      "https://example.com/recipes/onion-soup",
    );

    // www. + fragment + trailing slash are all normalised away — the
    // lookup must hit the same key the pipeline-end dedupe uses.
    const result = await caller.capture.fromUrl({
      url: "https://www.example.com/recipes/onion-soup/#recipe",
    });

    expect(result.duplicateRecipeId).toBe(existing.id);
    const row = await readJob(result.importJobId);
    expect(row).toMatchObject({
      inputKind: "url",
      inputRef: "https://www.example.com/recipes/onion-soup/#recipe", // raw input kept
      status: "duplicate",
      step: null, // nothing was ever queued — no retryable step, like cancel
      recipeId: existing.id, // the inbox "open library copy" link
      attempts: 0,
    });

    // The whole point of the shortcut: NO pipeline task was ever scheduled.
    expect(await enqueuedForJob(db, "imports.fetch", result.importJobId)).toBe(
      0,
    );

    const [notification] = await db
      .select()
      .from(schema.notifications)
      .where(eq(schema.notifications.userId, user.id));
    expect(notification).toMatchObject({
      kind: "import_duplicate",
      payload: { jobId: result.importJobId, recipeId: existing.id },
    });
  });

  it("dedupes equivalent Instagram URL variants before downloading", async () => {
    const existing = await libraryCopy(
      user.id,
      "https://www.instagram.com/reel/ABC_123/",
    );

    const result = await caller.capture.fromUrl({
      url: "https://instagram.com/chef/reels/ABC_123/?igsh=tracking",
    });

    expect(result.duplicateRecipeId).toBe(existing.id);
    expect(await readJob(result.importJobId)).toMatchObject({
      inputKind: "video",
      status: "duplicate",
      step: null,
      recipeId: existing.id,
    });
    expect(
      await enqueuedForJob(db, "imports.video_fetch", result.importJobId),
    ).toBe(0);
  });

  it("dedupes equivalent YouTube URL variants before downloading", async () => {
    const existing = await libraryCopy(
      user.id,
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    );

    const result = await caller.capture.fromUrl({
      url: "https://youtu.be/dQw4w9WgXcQ?si=tracking&t=30",
    });

    expect(result.duplicateRecipeId).toBe(existing.id);
    expect(await readJob(result.importJobId)).toMatchObject({
      inputKind: "video",
      status: "duplicate",
      step: null,
      recipeId: existing.id,
    });
    expect(
      await enqueuedForJob(db, "imports.video_fetch", result.importJobId),
    ).toBe(0);
  });

  it("a first-time URL still enqueues the fetch task and reports no duplicate", async () => {
    const result = await caller.capture.fromUrl({
      url: "https://example.com/fresh-recipe",
    });

    expect(result.duplicateRecipeId).toBeNull();
    expect(await readJob(result.importJobId)).toMatchObject({
      status: "queued",
      step: "fetch",
      recipeId: null,
    });
    expect(await enqueuedForJob(db, "imports.fetch", result.importJobId)).toBe(
      1,
    );
  });

  it("a source without a linked recipe does not shortcut the pipeline", async () => {
    // A pre-pipeline capture (recipe_id NULL) with a normalised URL: there
    // is no recipe to return, so the pipeline runs and the final dedupe
    // step decides.
    await db.insert(schema.sources).values({
      kind: "web",
      url: "https://example.com/in-flight",
      normalisedUrl: "https://example.com/in-flight",
    });

    const result = await caller.capture.fromUrl({
      url: "https://example.com/in-flight",
    });

    expect(result.duplicateRecipeId).toBeNull();
    expect(await enqueuedForJob(db, "imports.fetch", result.importJobId)).toBe(
      1,
    );
  });
});

describe("capture.fromText", () => {
  it("persists the text on the row and chains straight to structure (no fetch)", async () => {
    const { importJobId } = await caller.capture.fromText({
      text: "Onion soup\n\n1 onion\n2 tbsp butter\n\nFry the onion in the butter.",
    });

    const row = await readJob(importJobId);
    expect(row).toMatchObject({
      createdByUserId: user.id,
      inputKind: "text",
      status: "queued",
      step: "structure", // skips fetch entirely
      readerText:
        "Onion soup\n\n1 onion\n2 tbsp butter\n\nFry the onion in the butter.",
      translate: true,
    });

    expect(await enqueuedForJob(db, "imports.structure", importJobId)).toBe(1);
    expect(await enqueuedForJob(db, "imports.fetch", importJobId)).toBe(0);
  });

  it("rejects empty and oversized text", async () => {
    await expect(
      caller.capture.fromText({ text: "   " }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      caller.capture.fromText({ text: "x".repeat(200_001) }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});

describe("capture.cancel", () => {
  it("cancels a queued job: failed with a cancelled message, step cleared", async () => {
    const job = await insertJob(user.id, { step: "fetch" });

    await expect(caller.capture.cancel({ id: job.id })).resolves.toEqual({
      ok: true,
    });

    const row = await readJob(job.id);
    expect(row.status).toBe("failed");
    // The step is cleared: a cancelled job is not a real failure and must
    // not be retryable (jobs.retry refuses step-less failures — same rule
    // as the video fail-fast path).
    expect(row.step).toBeNull();
    expect(JSON.parse(row.lastError!)).toMatchObject({
      key: "inbox:error.cancelled",
    });
  });

  it("cancel removes the still-pending queue task (no stale task runs later)", async () => {
    // What capture.fromUrl actually does: job row + enqueued imports.fetch.
    const { importJobId } = await caller.capture.fromUrl({
      url: "https://example.com/recipes/onion-soup",
    });
    expect(await enqueuedForJob(db, "imports.fetch", importJobId)).toBe(1);

    await caller.capture.cancel({ id: importJobId });

    const row = await readJob(importJobId);
    expect(row).toMatchObject({ status: "failed" });
    expect(JSON.parse(row.lastError!)).toMatchObject({
      key: "inbox:error.cancelled",
    });
    // The queue task for the cancelled job is gone in the same transaction
    // as the state change — the worker has nothing left to run against the
    // failed row (regression: the stale task used to fire later, throw an
    // illegal-transition CONFLICT, and get retried into a retry storm).
    expect(await enqueuedForJob(db, "imports.fetch", importJobId)).toBe(0);
  });

  it("a cancelled job cannot be retried (its step was cleared)", async () => {
    const job = await insertJob(user.id, { step: "fetch" });
    await caller.capture.cancel({ id: job.id });

    await expect(caller.jobs.retry({ id: job.id })).rejects.toMatchObject({
      code: "CONFLICT",
    });
  });

  it("rejects cancelling a job that is not queued", async () => {
    for (const status of [
      "running",
      "needs_review",
      "done",
      "failed",
    ] as const) {
      const job = await insertJob(user.id, { status });
      await expect(
        caller.capture.cancel({ id: job.id }),
        status,
      ).rejects.toMatchObject({ code: "CONFLICT" });
    }
  });

  it("cannot cancel another user's job (NOT_FOUND, no existence leak)", async () => {
    const foreign = await insertJob(otherUser.id);
    await expect(
      caller.capture.cancel({ id: foreign.id }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("admins can cancel any user's queued job", async () => {
    const foreign = await insertJob(otherUser.id, { step: "fetch" });
    await expect(
      adminCaller.capture.cancel({ id: foreign.id }),
    ).resolves.toEqual({ ok: true });
    expect((await readJob(foreign.id)).status).toBe("failed");
  });
});

describe("transactional enqueue (acceptance: no orphan job, no orphan task)", () => {
  it("a rolled-back capture leaves neither the job row nor the queued task", async () => {
    // Same code path the router uses (createCaptureJob): insert row +
    // enqueue task, then a failure in the same transaction. Both must roll
    // back together.
    const userId = user.id;
    await expect(
      db.transaction(async (tx) => {
        await createCaptureJob(tx, {
          userId,
          inputKind: "url",
          inputRef: "https://example.com/rollback",
          translate: true,
          step: "fetch",
        });
        throw new Error("boom — output persist failed");
      }),
    ).rejects.toThrow("boom");

    const rows = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(schema.importJobs)
      .where(eq(schema.importJobs.inputRef, "https://example.com/rollback"));
    expect(rows[0]!.n).toBe(0);

    // The whole transaction rolled back, so the enqueue never committed:
    // no task for the job (or for anything else) may exist.
    const tasks = await db.execute(
      sql`select count(*)::int as n from graphile_worker._private_jobs`,
    );
    expect(tasks.rows[0]!.n as number).toBe(0);
  });
});
