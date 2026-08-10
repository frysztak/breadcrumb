import { eq } from "drizzle-orm";
import { z } from "zod";

import type { Db, DbTx } from "../../db/client.js";
import { importJobs, type ImportJob } from "../../db/schema/index.js";
import { AppError } from "../../errors.js";
import { enqueue } from "../../jobs/index.js";
import { publish } from "../../notifications/bus.js";

/**
 * import_jobs state machine (breadcrumb-raz.13, TECH_DESIGN T6).
 *
 * The queue library owns "run this function, retry on failure"; it does NOT
 * own product state. import_jobs is the source of truth for the import inbox,
 * and every status/step change goes through advance() — the ONE function that
 * may write status/step/attempts/last_error — so the transition table cannot
 * be bypassed by a sloppy UPDATE somewhere. Everything else in the codebase
 * (pipeline tasks, the jobs tRPC router, the retry helper) calls advance or
 * the pure assertTransition below.
 *
 *   queued       -> running
 *   running      -> running (step advance), needs_review, failed, done
 *   failed       -> queued (retry)
 *   needs_review -> done (user accepted in the review screen), failed
 *   done         -> (terminal)
 *
 * attempts counts RUN ENTRIES, not steps: it increments exactly on each
 * transition INTO running (a fresh start, or a retry), and stays put for the
 * running -> running step advances in between. That is the number the inbox
 * and the retry policy mean by "how many times did we try this import".
 */

/** The stable step identifiers the UI maps to translated labels (raz.2dn.11).
 * Never store prose in import_jobs.step — last_error is the user-message
 * column (raz.25: a JSON-serialized UserMessage of stable key + params, see
 * jobs/retry.ts; callers serialize, this state machine passes strings). */
export const PIPELINE_STEPS = [
  "ingest",
  "fetch",
  "structure",
  "translate",
  "parse_ingredients",
  "match_foods",
  "suggest_tags",
  "embed",
  "dedupe",
] as const;
export type PipelineStep = (typeof PIPELINE_STEPS)[number];
export const pipelineStepSchema = z.enum(PIPELINE_STEPS);

/** Runtime guard for step values read back from the text column. */
export function isPipelineStep(value: unknown): value is PipelineStep {
  return pipelineStepSchema.safeParse(value).success;
}

export const JOB_STATUSES = [
  "queued",
  "running",
  "needs_review",
  "failed",
  "done",
] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

/** The legal transition table. Every rejected transition is rejected HERE. */
const TRANSITIONS: Record<JobStatus, readonly JobStatus[]> = {
  queued: ["running"],
  running: ["running", "needs_review", "failed", "done"],
  failed: ["queued"],
  needs_review: ["done", "failed"],
  done: [],
};

export function canTransition(from: JobStatus, to: JobStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

/**
 * Throws a CONFLICT AppError when `from -> to` is not in the table. Pure and
 * side-effect free, so the whole table (including every rejected transition)
 * is unit-testable without a database.
 */
export function assertTransition(from: JobStatus, to: JobStatus): void {
  if (!canTransition(from, to)) {
    throw new AppError(
      "CONFLICT",
      `illegal import job transition: ${from} -> ${to}`,
    );
  }
}

/**
 * The stable task name for a pipeline step — the step column and the queue
 * task name are the same identifier, so a retry of step X re-enqueues exactly
 * the task that was running when the job failed (issue contract).
 */
export function taskNameForStep(step: PipelineStep): string {
  return `imports.${step}`;
}

export interface AdvanceInput {
  status: JobStatus;
  /** New step (running -> running step advance, or the step a retry starts).
   * Omitted = keep the current step. */
  step?: PipelineStep | null;
  /** last_error: string sets it (JSON-serialized UserMessage per raz.25),
   * null clears it, omitted leaves it alone. */
  error?: string | null;
}

/**
 * The one write path for job state. Reads the current row (locked), checks
 * the transition, then updates status/step/attempts/last_error/updated_at in
 * a SINGLE statement, and publishes a job_status event on the same executor —
 * so inside a transaction the event commits atomically with the state change
 * (the LISTEN bridge delivers it exactly when the tx commits).
 *
 * Pass the caller's transaction when the state change must commit with other
 * work (pipeline steps, retry): the row lock is held until that tx ends, so a
 * concurrent advance on the same job cannot interleave a state check against
 * a stale read.
 *
 * Throws NOT_FOUND for an unknown job id and CONFLICT for an illegal
 * transition — in both cases nothing is written (acceptance: "throws and
 * does not write").
 */
export async function advance(
  executor: Db | DbTx,
  jobId: string,
  input: AdvanceInput,
): Promise<ImportJob> {
  const [job] = await executor
    .select()
    .from(importJobs)
    .where(eq(importJobs.id, jobId))
    .for("update");
  if (job === undefined) {
    throw new AppError("NOT_FOUND", "import job not found");
  }
  assertTransition(job.status, input.status);

  // One run attempt per ENTRY into running: a retried job (failed -> queued
  // -> running) counts again, but the running -> running step advances in
  // between do not (acceptance: "once per run entry, not per step").
  const attempts =
    input.status === "running" && job.status !== "running"
      ? job.attempts + 1
      : job.attempts;
  const step = input.step === undefined ? job.step : input.step;
  const lastError = input.error === undefined ? job.lastError : input.error;

  const [updated] = await executor
    .update(importJobs)
    .set({
      status: input.status,
      step,
      attempts,
      lastError,
      updatedAt: new Date(),
    })
    .where(eq(importJobs.id, jobId))
    .returning();
  if (updated === undefined) {
    throw new AppError("NOT_FOUND", "import job not found");
  }

  await publish(executor, job.createdByUserId, {
    type: "job_status",
    jobId,
    status: input.status,
    step,
  });
  return updated;
}

/**
 * Step chaining (T6): a pipeline task ends by enqueuing the NEXT task in the
 * same transaction that persists its own output. This is that call — advance
 * the job row to the next step AND schedule its task, atomically: the job can
 * never sit at step X with no work scheduled for it, and a rolled-back output
 * never leaves a dangling enqueue.
 *
 * Each pipeline task's handler calls this as the last thing inside
 * `db.transaction(...)` (see jobs/tasks/imports.ts). `payload` is the next
 * task's payload, forwarded verbatim to enqueue().
 */
export async function chain(
  tx: DbTx,
  jobId: string,
  nextStep: PipelineStep,
  payload: unknown,
): Promise<void> {
  await advance(tx, jobId, { status: "running", step: nextStep });
  await enqueue(tx, taskNameForStep(nextStep), payload);
}
