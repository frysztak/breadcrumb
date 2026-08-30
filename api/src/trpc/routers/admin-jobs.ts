import { and, desc, eq, gte, sql } from "drizzle-orm";
import { z } from "zod";

import { pool } from "../../db/client.js";
import { aiUsage, importJobs, users } from "../../db/schema/index.js";
import { JOB_STATUSES, retryFailedJob } from "../../domain/jobs/state.js";
import { AppError } from "../../errors.js";
import {
  STALE_LOCK_AGE_MS,
  releaseStaleJobLocks,
} from "../../jobs/stale-locks.js";
import { adminProcedure, t } from "../init.js";

/**
 * Admin Jobs console (specs/ui/admin-panel-brief.md §8, G1/G2/G3/G4/G7/G10).
 *
 * Distinct from `jobs.ts` (the import inbox): this surface shows EVERY job
 * (dismissed included, flagged rather than hidden) and exposes queue
 * internals the inbox has no business knowing about. G5 (force-requeue),
 * G6 (cancel a running job) and G8 (step timeline) are deliberately not
 * built here — see breadcrumb-2s3.7/.8/.9.
 *
 * "Stale lock" / "wedged" is defined once, consistently, everywhere in this
 * file: a `running` job whose graphile_worker lock is older than
 * STALE_LOCK_AGE_MS (the same threshold the boot-time sweep uses). A
 * correlated subquery against `graphile_worker._private_jobs` reads that —
 * there is no Drizzle schema for graphile-worker's internal table, so this
 * is raw `sql` the same way `jobs/index.ts` talks to it.
 */

const jobKeySql = (idColumn: typeof importJobs.id) =>
  sql`'import:' || ${idColumn}`;

/** Per-row lock state, correlated by the job's queue key. Cheap enough for
 * an admin console page (≤100 rows) — not a hot path. */
const lockedAtSql = sql<Date | string | null>`(
  select locked_at from graphile_worker._private_jobs
  where key = ${jobKeySql(importJobs.id)}
  limit 1
)`;

function normalizeTimestamp(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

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

export const adminJobsRouter = t.router({
  /** Queue health strip (G1): one aggregate query per figure, run together.
   * No new tables — status counts and the ai_usage sum are cheap group-bys,
   * the stale-lock count reuses the same lock definition as list()/byId(). */
  health: adminProcedure.query(async ({ ctx }) => {
    const cutoff = new Date(Date.now() - STALE_LOCK_AGE_MS);
    const since24h = new Date(Date.now() - 24 * 60 * 60_000);

    const [statusCounts, oldestQueued, failed24h, staleLocks, spend24h] =
      await Promise.all([
        ctx.db
          .select({
            status: importJobs.status,
            count: sql<number>`count(*)::int`,
          })
          .from(importJobs)
          .groupBy(importJobs.status),
        ctx.db
          .select({ oldest: sql<Date | null>`min(${importJobs.createdAt})` })
          .from(importJobs)
          .where(eq(importJobs.status, "queued")),
        ctx.db
          .select({ count: sql<number>`count(*)::int` })
          .from(importJobs)
          .where(
            and(
              eq(importJobs.status, "failed"),
              gte(importJobs.updatedAt, since24h),
            ),
          ),
        ctx.db.execute(sql`
          select count(*)::int as count
          from import_jobs ij
          join graphile_worker._private_jobs gw
            on gw.key = 'import:' || ij.id
          where ij.status = 'running'
            and gw.locked_at is not null
            and gw.locked_at < ${cutoff}
        `),
        ctx.db
          .select({
            total: sql<string | null>`sum(${aiUsage.costMicros})`,
            unknown: sql<number>`count(*) filter (where ${aiUsage.costMicros} is null)::int`,
          })
          .from(aiUsage)
          .where(gte(aiUsage.createdAt, since24h)),
      ]);

    const byStatus = Object.fromEntries(
      statusCounts.map((row) => [row.status, row.count]),
    ) as Partial<Record<(typeof JOB_STATUSES)[number], number>>;

    const unknownSpend24h = Number(spend24h[0]?.unknown ?? 0);

    return {
      running: byStatus.running ?? 0,
      queued: byStatus.queued ?? 0,
      oldestQueuedAt: oldestQueued[0]?.oldest ?? null,
      failed24h: failed24h[0]?.count ?? 0,
      needsReview: byStatus.needs_review ?? 0,
      staleLocks: Number(
        (staleLocks.rows[0] as { count?: number } | undefined)?.count ?? 0,
      ),
      aiSpendMicros24h:
        unknownSpend24h > 0 ? null : Number(spend24h[0]?.total ?? 0),
    };
  }),

  /** Every job, newest first — dismissed included (flagged, never hidden;
   * that split from the inbox is the whole point of this surface). */
  list: adminProcedure
    .input(
      z.object({
        cursor: z.string().optional(),
        status: z.enum(JOB_STATUSES).optional(),
        limit: z.number().int().min(1).max(100).default(25),
      }),
    )
    .query(async ({ ctx, input }) => {
      const conditions = [];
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
          id: importJobs.id,
          createdByUserId: importJobs.createdByUserId,
          inputKind: importJobs.inputKind,
          inputRef: importJobs.inputRef,
          status: importJobs.status,
          step: importJobs.step,
          attempts: importJobs.attempts,
          lastError: importJobs.lastError,
          recipeId: importJobs.recipeId,
          dismissedAt: importJobs.dismissedAt,
          createdBy: users.displayName,
          createdAt: importJobs.createdAt,
          updatedAt: importJobs.updatedAt,
          lockedAt: lockedAtSql,
          createdAtText: sql<string>`${importJobs.createdAt}::text`,
        })
        .from(importJobs)
        .leftJoin(users, eq(users.id, importJobs.createdByUserId))
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .orderBy(desc(importJobs.createdAt), desc(importJobs.id))
        .limit(input.limit + 1);

      const cutoff = Date.now() - STALE_LOCK_AGE_MS;
      const hasMore = rows.length > input.limit;
      const page = hasMore ? rows.slice(0, input.limit) : rows;
      const last = page[page.length - 1];
      return {
        items: page.map((row) => ({
          id: row.id,
          createdByUserId: row.createdByUserId,
          inputKind: row.inputKind,
          inputRef: row.inputRef,
          status: row.status,
          step: row.step,
          attempts: row.attempts,
          lastError: row.lastError,
          recipeId: row.recipeId,
          dismissedAt: row.dismissedAt,
          createdBy: row.createdBy,
          createdAt: row.createdAt,
          updatedAt: row.updatedAt,
          // Wedged: running, and the queue lock is older than the same
          // threshold the boot sweep uses. Defined ONCE, reused by health().
          wedged:
            row.status === "running" &&
            row.lockedAt !== null &&
            normalizeTimestamp(row.lockedAt).getTime() < cutoff,
        })),
        nextCursor:
          hasMore && last !== undefined
            ? encodeCursor(last.createdAtText, last.id)
            : null,
      };
    }),

  /** One job — any id, no ownership check (admin surface). Adds the
   * per-job AI-usage trace (G3) and the queue-internal facts (G4) on top
   * of the base projection (G2). */
  byId: adminProcedure
    .input(z.object({ id: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const [job] = await ctx.db
        .select()
        .from(importJobs)
        .where(eq(importJobs.id, input.id))
        .limit(1);
      if (job === undefined)
        throw new AppError("NOT_FOUND", "import job not found");

      const [trace, queueRows] = await Promise.all([
        ctx.db
          .select({
            id: aiUsage.id,
            task: aiUsage.task,
            model: aiUsage.model,
            promptTokens: aiUsage.promptTokens,
            completionTokens: aiUsage.completionTokens,
            costMicros: aiUsage.costMicros,
            createdAt: aiUsage.createdAt,
          })
          .from(aiUsage)
          .where(eq(aiUsage.jobId, job.id))
          .orderBy(aiUsage.createdAt),
        ctx.db.execute(sql`
          select run_at, locked_at, locked_by, attempts, max_attempts
          from graphile_worker._private_jobs
          where key = 'import:' || ${job.id}
          limit 1
        `),
      ]);

      const queueRow = queueRows.rows[0] as
        | {
            run_at: Date | string;
            locked_at: Date | string | null;
            locked_by: string | null;
            attempts: number;
            max_attempts: number;
          }
        | undefined;

      const cutoff = Date.now() - STALE_LOCK_AGE_MS;
      return {
        id: job.id,
        createdByUserId: job.createdByUserId,
        inputKind: job.inputKind,
        inputRef: job.inputRef,
        readerText: job.readerText,
        blobId: job.blobId,
        status: job.status,
        step: job.step,
        attempts: job.attempts,
        lastError: job.lastError,
        recipeId: job.recipeId,
        translate: job.translate,
        extractionPath: job.extractionPath,
        dismissedAt: job.dismissedAt,
        createdAt: job.createdAt,
        updatedAt: job.updatedAt,
        wedged:
          job.status === "running" &&
          queueRow?.locked_at !== null &&
          queueRow?.locked_at !== undefined &&
          normalizeTimestamp(queueRow.locked_at).getTime() < cutoff,
        trace,
        queueState:
          queueRow === undefined
            ? null
            : {
                runAt: normalizeTimestamp(queueRow.run_at),
                lockedAt:
                  queueRow.locked_at === null
                    ? null
                    : normalizeTimestamp(queueRow.locked_at),
                lockedBy: queueRow.locked_by,
                attempts: queueRow.attempts,
                maxAttempts: queueRow.max_attempts,
              },
      };
    }),

  /** Bulk retry (G7): one transaction per id, so one bad id in a cluster
   * cannot roll back the rest. Reuses the exact retry logic jobs.retry
   * uses — retryFailedJob is the single place that knows how. */
  retryBulk: adminProcedure
    .input(z.object({ ids: z.array(z.string().uuid()).min(1).max(50) }))
    .mutation(async ({ ctx, input }) => {
      const succeeded: string[] = [];
      const failed: { id: string; message: string }[] = [];
      for (const id of input.ids) {
        try {
          await retryFailedJob(ctx.db, id);
          succeeded.push(id);
        } catch (err) {
          failed.push({
            id,
            message: err instanceof Error ? err.message : "retry failed",
          });
        }
      }
      return { succeeded, failed };
    }),

  /** Manually triggers the same sweep that normally runs once at boot
   * (G10) — releaseStaleJobLocks unlocks every graphile-worker job whose
   * lock is older than STALE_LOCK_AGE_MS, project-wide (not import-only:
   * an orphaned lock on any task is worth releasing, same as at boot). */
  releaseStaleLocks: adminProcedure.mutation(async () => {
    const released = await releaseStaleJobLocks(pool);
    return { released };
  }),
});
