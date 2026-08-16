import type { Pool } from "pg";

/**
 * Stale-lock sweep for graphile-worker (breadcrumb-6x0).
 *
 * graphile-worker 0.17 releases job locks ONLY on graceful shutdown
 * (force_unlock_workers with its own worker id). A worker killed mid-task —
 * bun --watch dev restart, OOM, deploy kill — orphans its in-flight locks
 * FOREVER: the job sits locked next to a live polling worker and no sweep
 * ever claims it (observed: an import stuck at parse_ingredients for 25+
 * minutes while the worker polled happily).
 *
 * The worker entrypoint runs this ONCE at boot, before the runner starts
 * polling. A lock older than the threshold is dead by construction: no task
 * in this system legitimately runs 15 minutes (the slowest observed step is
 * a ~90s LLM extraction call), and a process cannot survive a restart, so
 * the lock's owner no longer exists. The tradeoff is deliberate: a genuinely
 * runaway >15-min task in a LIVE worker would be re-run once — recovering a
 * permanently stuck import beats double-running a pathological one.
 */
export const STALE_LOCK_AGE_MS = 15 * 60_000;

/** Unlock every job whose lock is older than the threshold. Returns how many
 * were released (0 = nothing to do; boot logs only when > 0). */
export async function releaseStaleJobLocks(
  pool: Pool,
  now: Date = new Date(),
): Promise<number> {
  const cutoff = new Date(now.getTime() - STALE_LOCK_AGE_MS);
  const result = await pool.query(
    `update graphile_worker._private_jobs
     set locked_at = null, locked_by = null
     where locked_at is not null and locked_at < $1`,
    [cutoff],
  );
  return result.rowCount ?? 0;
}
