import { eq } from "drizzle-orm";
import type { JobHelpers } from "graphile-worker";

import { db, type Db, type DbTx } from "../db/client.js";
import * as schema from "../db/schema/index.js";
import { AppError } from "../errors.js";

/**
 * Job failure policy (TECH_DESIGN T6, breadcrumb-raz.12).
 *
 * Two outcomes, decided by error type:
 *
 *  - TransientError  — network, HTTP 429, HTTP 5xx. RETHROW so graphile-worker
 *    reschedules with exponential backoff (its own run_at += exp(attempts)
 *    seconds), capped at DEFAULT_MAX_ATTEMPTS.
 *  - PermanentError  — schema violation, unsupported input, missing model
 *    config. Catch, mark the owning import_job failed with a USER-READABLE
 *    last_error, and swallow the error so the queue does NOT retry. Product
 *    state lives in import_jobs (T6), not in the queue's internal tables.
 *
 * Transient failures also get a terminal state: when the last retry fails
 * (attempts == max_attempts), runImportStep records status 'failed' on the
 * import_job too — a queue job that stopped retrying must not leave its
 * import_job looking queued/running forever.
 *
 * Handlers are the only place a raw provider string could reach
 * last_error: the contract is that they wrap provider failures in one of
 * these two error types with a curated message, never throw the raw error.
 */

/** Cap for automatic retries. Per-job `maxAttempts` overrides this. */
export const DEFAULT_MAX_ATTEMPTS = 5;

/** Throw (or rethrow) when the failure is worth retrying with backoff. */
export class TransientError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TransientError";
  }
}

/**
 * Throw when the failure is deterministic and retrying cannot help. The
 * message IS what the user sees in the import inbox (last_error), so it must
 * be written for a human, never copied from a provider.
 */
export class PermanentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PermanentError";
  }
}

export type RetryDecision = "retry" | "fail-fast";

/**
 * Decides whether a thrown value should be retried. Unknown errors default to
 * "retry" — graphile-worker would retry them anyway, and a wrongly-retried
 * job costs less than one that silently dies.
 */
export function classifyRetry(err: unknown): RetryDecision {
  if (err instanceof TransientError) return "retry";
  if (err instanceof PermanentError) return "fail-fast";
  if (err instanceof AppError && err.appCode === "MODEL_NOT_CONFIGURED") {
    // Missing model config (raz.19) is deterministic: no amount of retrying
    // conjures a model into existence.
    return "fail-fast";
  }
  const status = httpStatus(err);
  if (status !== undefined && (status === 429 || status >= 500)) {
    return "retry";
  }
  if (status !== undefined) return "fail-fast";
  return "retry";
}

/**
 * The message that may reach import_jobs.last_error. Every branch returns a
 * curated string — a raw provider error message (often a stack trace, key
 * name, or internal URL) never survives this function.
 *
 * `exhausted` (transient/unknown failures after the final retry) swaps the
 * "will retry automatically" phrasing for a terminal one — that job is not
 * coming back on its own.
 */
export function userReadableMessage(
  err: unknown,
  opts?: { exhausted?: boolean },
): string {
  if (err instanceof PermanentError) return err.message;
  if (err instanceof AppError && err.appCode === "MODEL_NOT_CONFIGURED") {
    return err.message;
  }
  if (opts?.exhausted) {
    return "We couldn't finish this import after several tries. You can retry it from the inbox.";
  }
  if (err instanceof TransientError) {
    return "Processing hit a temporary problem and will retry automatically.";
  }
  const status = httpStatus(err);
  if (status === 429) {
    return "The AI service is busy — this import will retry automatically.";
  }
  if (status !== undefined && status >= 500) {
    return "The AI service had a problem — this import will retry automatically.";
  }
  if (status !== undefined) {
    return "The AI service rejected this import as invalid.";
  }
  return "We couldn't finish processing this import. You can retry it from the inbox.";
}

/**
 * Marks the import_job failed with a mapped last_error. Call this from a
 * handler's catch site when classifyRetry says "fail-fast", then return
 * WITHOUT rethrowing — a rethrow would make graphile-worker retry (and
 * eventually permanently fail, with a raw error in its tables) a job whose
 * outcome is already recorded in import_jobs.
 */
export async function failImportJob(
  txOrDb: Db | DbTx,
  jobId: string,
  err: unknown,
  opts?: { exhausted?: boolean },
): Promise<void> {
  await txOrDb
    .update(schema.importJobs)
    .set({ status: "failed", lastError: userReadableMessage(err, opts) })
    .where(eq(schema.importJobs.id, jobId));
}

/**
 * Wrapper for one import pipeline step inside a job handler. Applies the
 * failure policy: anything classifyRetry deems fail-fast (PermanentError,
 * MODEL_NOT_CONFIGURED, non-transient HTTP statuses) is recorded on the
 * import_job and swallowed — do NOT rethrow, or the queue would retry a
 * decided failure. Everything else (TransientError, unknown, 429/5xx)
 * rethrows for graphile-worker to retry with backoff.
 *
 * RETRY EXHAUSTION: transient failures eventually hit maxAttempts, after
 * which the queue stops retrying and the import_job would sit forever in its
 * old status with a NULL last_error. The hook here catches that on the final
 * attempt (helpers.job.attempts >= helpers.job.max_attempts) and writes the
 * terminal state — status 'failed', a "retry from the inbox" message — before
 * swallowing. Import steps that want this must route through this wrapper.
 *
 * ```ts
 * defineTask("imports.extract", {
 *   schema: z.object({ importJobId: z.string().uuid() }),
 *   run: async ({ payload, helpers }) => {
 *     await runImportStep({
 *       jobId: payload.importJobId,
 *       helpers,
 *       run: async () => {
 *         // provider calls, parsing, writes…
 *       },
 *     });
 *   },
 * });
 * ```
 */
export async function runImportStep(opts: {
  jobId: string;
  /** The executing job's helpers — attempts/max_attempts detect the last try. */
  helpers: JobHelpers;
  run: () => Promise<void>;
}): Promise<void> {
  const { jobId, helpers, run } = opts;
  try {
    await run();
  } catch (err) {
    const decision = classifyRetry(err);
    if (decision === "fail-fast") {
      await failImportJob(db, jobId, err);
      return;
    }
    // Transient/unknown: normal path rethrows for backoff. On the FINAL
    // attempt there is no next retry — record the terminal state now, then
    // swallow (the queue would otherwise hold the job as permanently failed
    // while import_jobs still says queued/running).
    if (helpers.job.attempts >= helpers.job.max_attempts) {
      await failImportJob(db, jobId, err, { exhausted: true });
      return;
    }
    throw err;
  }
}

function httpStatus(err: unknown): number | undefined {
  if (typeof err === "object" && err !== null && "status" in err) {
    const status = (err as { status?: unknown }).status;
    if (typeof status === "number") return status;
  }
  return undefined;
}
