import { sql } from "drizzle-orm";
import type { JobHelpers, TaskList } from "graphile-worker";
import type { z } from "zod";

import type { DbTx } from "../db/client.js";
import { logger } from "../logger.js";
import { DEFAULT_MAX_ATTEMPTS } from "./retry.js";

/**
 * OUR queue interface (TECH_DESIGN T6, breadcrumb-raz.12). graphile-worker is
 * the implementation today; everything else in the codebase talks to this
 * module, so swapping the queue library is a day's work.
 *
 * Two entry points:
 *
 *  - defineTask() at module scope registers a task + its Zod payload schema.
 *    The returned task object carries a TYPED enqueue() so callers can't
 *    enqueue a malformed payload at compile time.
 *  - enqueue(tx, name, payload, opts) for dynamic dispatch by name. MUST be
 *    called inside a Drizzle transaction: it runs graphile_worker.add_job()
 *    as SQL on the same tx, so the job row and its work commit or roll back
 *    together — the reason this queue was chosen over Redis-backed ones.
 *    The dynamic path is RUNTIME-validated only (schema.parse against the
 *    registry): use a task's typed .enqueue() for compile-time payload
 *    checks.
 *
 * Task handlers get { payload (Zod-parsed), jobId, helpers }; the Zod schema
 * is enforced again by the job runner before run() is called.
 *
 * Payload contract: schemas must be JSON-safe after parse (z.date() is fine —
 * Date round-trips through JSON as an ISO string — but Map/Set/bigint are
 * not). enqueueCore serializes the PARSE OUTPUT, so transforms and defaults
 * are applied before the payload is persisted.
 */

export interface TaskRunContext<TPayload> {
  payload: TPayload;
  /** graphile_worker.jobs.id of the executing job. */
  jobId: string;
  /** graphile-worker helpers: query(), logger, abortSignal. */
  helpers: JobHelpers;
}

export interface EnqueueOptions {
  /** Schedule for a later run (default: now). */
  runAt?: Date;
  /** Retry cap for this job; overrides the DEFAULT_MAX_ATTEMPTS default. */
  maxAttempts?: number;
  /** Dedupe key — re-enqueueing the same key updates the pending job. */
  jobKey?: string;
  /** Lower runs first (default: 0). */
  priority?: number;
}

export interface TaskDef<TSchema extends z.ZodType> {
  name: string;
  schema: TSchema;
  /** Typed enqueue bound to this task. */
  enqueue: (
    tx: DbTx,
    payload: z.infer<TSchema>,
    opts?: EnqueueOptions,
  ) => Promise<void>;
}

/** Worker-facing form: raw payload in, nothing out. Schema applied here. */
type TaskHandler = (rawPayload: unknown, helpers: JobHelpers) => Promise<void>;

const handlers = new Map<string, TaskHandler>();
const schemaByTask = new Map<string, z.ZodType>();

/**
 * Registers a task. `run` is the job body; it throws TransientError to be
 * retried or PermanentError to fail fast (see retry.ts). Throws if the name
 * is already registered — a duplicate name would silently shadow one handler.
 */
export function defineTask<TSchema extends z.ZodType>(def: {
  name: string;
  schema: TSchema;
  run: (ctx: TaskRunContext<z.infer<TSchema>>) => Promise<void> | void;
}): TaskDef<TSchema> {
  if (handlers.has(def.name)) {
    throw new Error(`task already registered: ${def.name}`);
  }
  handlers.set(def.name, async (rawPayload, helpers) => {
    // Parse in the job runner too: a job enqueued by a previous deploy with an
    // older payload shape must fail loudly, not silently drop fields.
    const payload = def.schema.parse(rawPayload);
    // One line per job at info (graphile-worker only logs "Completed task"
    // at info — pickup is debug and filtered out at the default LOG_LEVEL).
    logger.info({ jobId: helpers.job.id, task: def.name }, "job started");
    await def.run({ payload, jobId: helpers.job.id, helpers });
  });
  schemaByTask.set(def.name, def.schema);
  return {
    name: def.name,
    schema: def.schema,
    enqueue: (tx, payload, opts = {}) =>
      enqueueCore(tx, def.name, def.schema, payload, opts),
  };
}

/**
 * Enqueues a job by task name inside the given Drizzle transaction. Validates
 * the payload against the registered schema and persists the PARSED output
 * (so transforms/defaults survive). The task name is a runtime string — there
 * is no static payload check on this path; use a task's typed `.enqueue()`
 * for that. Unknown task names throw before any SQL runs.
 */
export function enqueue(
  tx: DbTx,
  name: string,
  payload: unknown,
  opts: EnqueueOptions = {},
): Promise<void> {
  const schema = schemaByTask.get(name);
  if (schema === undefined) {
    throw new Error(
      `unknown task "${name}" — register it with defineTask() before enqueueing`,
    );
  }
  return enqueueCore(tx, name, schema, payload, opts);
}

/**
 * The graphile-worker task list for the API process's job runner. All
 * registered tasks become handlers; payloads are Zod-parsed before run().
 */
export function taskList(): TaskList {
  return Object.fromEntries(handlers) as TaskList;
}

/**
 * The graphile-worker job key for an import job's pending task. At most one
 * import task is ever pending for a job (the row's `step` IS the queued
 * task), so the key is just the job id: re-enqueueing with the same key
 * (e.g. jobs.retry racing a still-pending task) dedupes instead of
 * duplicating, and removePendingImport() can drop the whole pending task in
 * one call. graphile-worker clears a LOCKED job's key when the same key is
 * re-added (its world state is stale), so chaining step->step under one key
 * is safe.
 */
export function importJobKey(importJobId: string): string {
  return `import:${importJobId}`;
}

/**
 * Removes a job's still-PENDING import task from the queue (capture.cancel).
 * Uses graphile-worker's own remove_job: deletes the job when a worker has
 * not claimed it yet; if a worker already claimed it, marks it non-retrying
 * (a cancel that raced a claim must not let the stale task run — or retry —
 * against the now-failed row). No-op when nothing is pending.
 */
export async function removePendingImport(
  tx: DbTx,
  importJobId: string,
): Promise<void> {
  await tx.execute(
    sql`SELECT graphile_worker.remove_job(${importJobKey(importJobId)})`,
  );
}

async function enqueueCore(
  tx: DbTx,
  name: string,
  schema: z.ZodType,
  payload: unknown,
  opts: EnqueueOptions,
): Promise<void> {
  const body = payload === undefined ? {} : payload;
  // Validate AND serialize the parse output: a z.date() (or transform)
  // validates on the raw input but must be persisted as its parsed form,
  // or the job runner's schema.parse would throw on every attempt.
  const parsed = schema.parse(body);

  const runAt = opts.runAt?.toISOString() ?? null;
  // Our retry policy caps attempts at 5 (retry.ts) unless a job opts out.
  // graphile-worker's own default is 25; only this interface's jobs get ours.
  const maxAttempts = opts.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const jobKey = opts.jobKey ?? null;
  const priority = opts.priority ?? null;

  // Same call graphile-worker's own addJob() helper makes — but executed on
  // the caller's transaction, so the enqueue commits atomically with its
  // surrounding work. NULLs are safe: the function coalesces them to the
  // documented defaults (payload '{}', now(), priority 0).
  await tx.execute(sql`
    SELECT graphile_worker.add_job(
      ${name},
      ${JSON.stringify(parsed)}::json,
      NULL::text,
      ${runAt}::timestamptz,
      ${maxAttempts}::int,
      ${jobKey}::text,
      ${priority}::int
    )
  `);
}

export { DEFAULT_MAX_ATTEMPTS };
