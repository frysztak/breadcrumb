import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";

import type { Context } from "../../context.js";
import { importJobs, users, type ImportJob } from "../../db/schema/index.js";
import {
  JOB_STATUSES,
  advance,
  isPipelineStep,
  taskNameForStep,
} from "../../domain/jobs/state.js";
import { AppError } from "../../errors.js";
import { enqueue, importJobKey } from "../../jobs/index.js";
import { publish } from "../../notifications/bus.js";
import { protectedProcedure, t } from "../init.js";

/**
 * import inbox (breadcrumb-raz.13, UI_DESIGN §3 + TECH_DESIGN T6).
 *
 * The projection every read uses. step is the STABLE identifier from the
 * pipeline union — the UI maps it to a translated label (raz.2dn.11), this
 * router never renders prose from it. last_error is a JSON-serialized
 * UserMessage (stable key + params, raz.25) — the client parses it and
 * translates; this router passes the string through untouched.
 * dismissed_at is a UI-hiding flag (dismiss), not a filter the client sees.
 */
const jobColumns = {
  id: importJobs.id,
  inputKind: importJobs.inputKind,
  inputRef: importJobs.inputRef,
  blobId: importJobs.blobId,
  status: importJobs.status,
  step: importJobs.step,
  lastError: importJobs.lastError,
  recipeId: importJobs.recipeId,
  createdAt: importJobs.createdAt,
  updatedAt: importJobs.updatedAt,
};

// ---------------------------------------------------------------------------
// Cursor pagination: same "<created-at-text>_<id>" keyset as foods/notifs.
// The timestamp side is the FULL-PRECISION text (created_at::text) — the
// driver truncates timestamptz to milliseconds when parsing Dates, and a
// ms-truncated cursor would exclude every row sharing the cursor row's
// millisecond. id breaks remaining ties, so pages are stable and gapless.
// ---------------------------------------------------------------------------

function encodeCursor(createdAtText: string, id: string): string {
  return `${createdAtText}_${id}`;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function decodeCursor(cursor: string): { createdAtText: string; id: string } {
  const [ts, id, ...rest] = cursor.split("_");
  if (ts === undefined || id === undefined || rest.length > 0) {
    throw new AppError("VALIDATION", "invalid cursor");
  }
  if (Number.isNaN(Date.parse(ts)) || !UUID_RE.test(id)) {
    throw new AppError("VALIDATION", "invalid cursor");
  }
  return { createdAtText: ts, id };
}

/**
 * Resolves a job row for the caller, enforcing the ownership rule: a user
 * sees only their own jobs; admins see all. Cross-user access reports
 * NOT_FOUND (not FORBIDDEN) so a job's existence is not leaked by probing
 * ids (acceptance: "a user cannot read another user's job by id"). Shared
 * with the capture router (cancel).
 */
export async function ownJob(
  ctx: Context & { user: NonNullable<Context["user"]> },
  jobId: string,
): Promise<ImportJob> {
  const [job] = await ctx.db
    .select()
    .from(importJobs)
    .where(eq(importJobs.id, jobId))
    .limit(1);
  if (
    job === undefined ||
    (job.createdByUserId !== ctx.user.id && ctx.user.role !== "admin")
  ) {
    throw new AppError("NOT_FOUND", "import job not found");
  }
  return job;
}

/**
 * The import inbox. Read surface only — job rows are created by the capture
 * procedures (raz.2dn.1) and advanced by the worker; retry/dismiss are the
 * only writes here, and both go through the domain state machine.
 */
export const jobsRouter = t.router({
  /**
   * The caller's own jobs, newest first. Admins pass { all: true } to see
   * every user's inbox. Dismissed jobs are hidden (the inbox never shows
   * what the user told it to hide); status filters to a single state.
   */
  list: protectedProcedure
    .input(
      z.object({
        cursor: z.string().optional(),
        status: z.enum(JOB_STATUSES).optional(),
        /** Admin-only escape hatch: every user's jobs, not just the caller's. */
        all: z.boolean().default(false),
        limit: z.number().int().min(1).max(50).default(25),
      }),
    )
    .query(async ({ ctx, input }) => {
      const conditions = [isNull(importJobs.dismissedAt)];
      if (!(input.all && ctx.user.role === "admin")) {
        conditions.push(eq(importJobs.createdByUserId, ctx.user.id));
      }
      if (input.status !== undefined) {
        conditions.push(eq(importJobs.status, input.status));
      }
      if (input.cursor !== undefined) {
        const c = decodeCursor(input.cursor);
        conditions.push(
          sql`(${importJobs.createdAt}, ${importJobs.id}) < (${c.createdAtText}::timestamptz, ${c.id})`,
        );
      }

      const rows = await ctx.db
        .select({
          ...jobColumns,
          // Screen 2a puts "{when} · {by}" on every inbox row, so the owner's
          // display name travels with the projection. leftJoin, not inner:
          // a job whose creator was deleted must still list (the row survives
          // the user), it just loses the attribution.
          createdBy: users.displayName,
          // Full-precision created_at::text for the cursor (see the header
          // comment): the driver's Date truncates to milliseconds, and a
          // ms-truncated cursor would silently skip every row sharing the
          // cursor row's millisecond (all of them under the frozen-time
          // harness — probe caught page 2 coming back empty).
          createdAtText: sql<string>`${importJobs.createdAt}::text`,
        })
        .from(importJobs)
        .leftJoin(users, eq(users.id, importJobs.createdByUserId))
        .where(and(...conditions))
        .orderBy(desc(importJobs.createdAt), desc(importJobs.id))
        .limit(input.limit + 1);

      const hasMore = rows.length > input.limit;
      const page = hasMore ? rows.slice(0, input.limit) : rows;
      const last = page[page.length - 1];
      return {
        items: page.map((row) => ({
          id: row.id,
          inputKind: row.inputKind,
          inputRef: row.inputRef,
          blobId: row.blobId,
          status: row.status,
          step: row.step,
          lastError: row.lastError,
          recipeId: row.recipeId,
          createdBy: row.createdBy,
          createdAt: row.createdAt,
          updatedAt: row.updatedAt,
        })),
        nextCursor:
          hasMore && last !== undefined
            ? encodeCursor(last.createdAtText, last.id)
            : null,
      };
    }),

  /** Exact per-user contribution to the inbox nav badge. Admins still see
   * their own pending work here; the all-users inbox toggle is a view mode,
   * not a reason to turn the rail into a global work counter. */
  needsReviewCount: protectedProcedure.query(async ({ ctx }) => {
    const [row] = await ctx.db
      .select({ count: sql<number>`count(*)::int` })
      .from(importJobs)
      .where(
        and(
          isNull(importJobs.dismissedAt),
          eq(importJobs.createdByUserId, ctx.user.id),
          eq(importJobs.status, "needs_review"),
        ),
      );
    return row?.count ?? 0;
  }),

  /** One job, ownership-enforced (admins see any id). */
  byId: protectedProcedure
    .input(z.object({ id: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const job = await ownJob(ctx, input.id);
      return {
        id: job.id,
        inputKind: job.inputKind,
        inputRef: job.inputRef,
        readerText: job.readerText,
        blobId: job.blobId,
        status: job.status,
        step: job.step,
        lastError: job.lastError,
        recipeId: job.recipeId,
        createdAt: job.createdAt,
        updatedAt: job.updatedAt,
      };
    }),

  /**
   * Re-run a FAILED import: resets the job to queued at the step that failed
   * and re-enqueues that step's task. The state change and the enqueue share
   * one transaction, so a re-queued job can never exist without work
   * scheduled for it (and a failed enqueue rolls the whole thing back —
   * acceptance: "the worker picks it up"). Only failed jobs are retryable.
   */
  retry: protectedProcedure
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const job = await ownJob(ctx, input.id);
      if (job.status !== "failed") {
        throw new AppError("CONFLICT", "only failed imports can be retried");
      }
      // The failed step is stored on the row (the task that was running when
      // it failed). A step-less failure cannot be retried — there is no task
      // to re-enqueue.
      if (job.step === null || !isPipelineStep(job.step)) {
        throw new AppError("CONFLICT", "failed import has no retryable step");
      }
      const failedStep = job.step;

      await ctx.db.transaction(async (tx) => {
        // failed -> queued: step stays on the failed step (advance keeps it
        // when not given), last_error is cleared for the re-run.
        await advance(tx, job.id, { status: "queued", error: null });
        // A retried job comes back to the inbox: dismiss is a hide flag that
        // must not survive re-activation (otherwise the re-run would stay
        // invisible in list() forever). No-op when it was never dismissed.
        await tx
          .update(importJobs)
          .set({ dismissedAt: null })
          .where(eq(importJobs.id, job.id));
        // Same key the original capture enqueued under: a retry racing a
        // still-pending task dedupes instead of scheduling a duplicate.
        await enqueue(
          tx,
          taskNameForStep(failedStep),
          { importJobId: job.id },
          { jobKey: importJobKey(job.id) },
        );
      });

      return { ok: true };
    }),

  /**
   * Hide a failed, done, or duplicate job from the inbox (dismissed_at set).
   * The row is kept for history — list() filters it out; there is no
   * un-dismiss. Other statuses cannot be dismissed: a queued/running job is
   * still moving, and needs_review is waiting on the user.
   */
  dismiss: protectedProcedure
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const job = await ownJob(ctx, input.id);
      if (
        job.status !== "failed" &&
        job.status !== "done" &&
        job.status !== "duplicate"
      ) {
        throw new AppError(
          "CONFLICT",
          "only failed, done, or duplicate imports can be dismissed",
        );
      }
      await ctx.db.transaction(async (tx) => {
        await tx
          .update(importJobs)
          .set({ dismissedAt: new Date() })
          .where(eq(importJobs.id, job.id));
        await publish(tx, job.createdByUserId, {
          type: "job_status",
          jobId: job.id,
          status: job.status,
          step: job.step,
        });
      });
      return { ok: true };
    }),
});
