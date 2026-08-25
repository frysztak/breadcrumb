import { eq } from "drizzle-orm";
import { z } from "zod";

import { db } from "../../db/client.js";
import { importJobs } from "../../db/schema/index.js";
import {
  PIPELINE_STEPS,
  advance,
  chain,
  taskNameForStep,
  type PipelineStep,
} from "../../domain/jobs/state.js";
import { logger } from "../../logger.js";
import { defineTask } from "../index.js";
import { PermanentError, runImportStep } from "../retry.js";

/**
 * The import pipeline as SEPARATE tasks chained by the job row (T6,
 * breadcrumb-raz.13): one task per step, named `imports.<step>` — the same
 * identifier the job row's `step` column holds, which is what makes retry
 * work ("re-enqueue the failed step" is just taskNameForStep(step)).
 *
 * TODAY these are FOUNDATION STUBS: each handler proves the chaining
 * machinery (advance the row + enqueue the next task in one transaction)
 * and walks the job through the full pipeline order to needs_review. The
 * real step bodies land with their features — ingest in breadcrumb-2dn.1
 * (capture ingest), the rest with the extraction pipeline — and replace
 * the body of `run` below, keeping the exact same structure:
 *
 *   runImportStep({ jobId, helpers, run: async () => {
 *     // ...do the step's real work (provider calls OUTSIDE the tx)...
 *     await db.transaction(async (tx) => {
 *       // ...persist the step's own output on tx...
 *       await chain(tx, jobId, NEXT, { importJobId: jobId });  // last step: advance(tx, jobId, { status: "needs_review" })
 *     });
 *   }});
 *
 * A step that ends the pipeline (dedupe) lands the job in needs_review —
 * the review screen then accepts (needs_review -> done) or rejects it
 * (needs_review -> failed), per the transition table in state.ts.
 */

/** Every pipeline task carries only the owning job — the step reads its
 * input from the job row / blob store / sources, not from the payload. */
export const importJobPayloadSchema = z.object({
  importJobId: z.string().uuid(),
});

/** Reads a pipeline job or stops the task: a deleted job cannot be retried. */
export async function loadImportJob(jobId: string) {
  const [job] = await db
    .select()
    .from(importJobs)
    .where(eq(importJobs.id, jobId))
    .limit(1);
  if (job === undefined) {
    throw new PermanentError("import job not found");
  }
  return job;
}

/** The pipeline order (TECH_DESIGN T6): what runs after a step succeeds.
 * null = terminal step — the job lands in needs_review, nothing is enqueued. */
const NEXT_STEP: Record<PipelineStep, PipelineStep | null> = {
  ingest: "fetch",
  fetch: "structure",
  // Never consulted: the real social-video tasks branch explicitly and rejoin
  // at structure. Entries keep the PipelineStep Record exhaustive.
  video_fetch: "transcribe",
  transcribe: "structure",
  structure: "translate",
  // Never consulted: the REAL vision step (vision-extract.ts) chains itself
  // to translate/parse_ingredients exactly like structure does. The entry
  // only keeps the Record complete for the PipelineStep union.
  vision_extract: "translate",
  translate: "parse_ingredients",
  parse_ingredients: "match_foods",
  match_foods: "suggest_tags",
  suggest_tags: "embed",
  embed: "dedupe",
  dedupe: null,
};

for (const step of PIPELINE_STEPS) {
  // Real step bodies register themselves in sibling modules. Keep only the
  // unfinished pipeline stages in this foundation stub loop.
  if (
    step === "fetch" ||
    step === "video_fetch" ||
    step === "transcribe" ||
    step === "structure" ||
    step === "vision_extract" ||
    step === "translate" ||
    step === "parse_ingredients" ||
    step === "match_foods" ||
    step === "suggest_tags" ||
    step === "embed" ||
    step === "dedupe"
  ) {
    continue;
  }
  defineTask({
    name: taskNameForStep(step),
    schema: importJobPayloadSchema,
    run: async ({ payload, helpers }) => {
      await runImportStep({
        jobId: payload.importJobId,
        helpers,
        run: async () => {
          const next = NEXT_STEP[step];
          logger.info(
            { jobId: payload.importJobId, step },
            "import pipeline step executed (foundation stub)",
          );
          await db.transaction(async (tx) => {
            if (next === null) {
              // Terminal step (dedupe): no next task to enqueue — the job
              // lands in the review screen. Two advances: the FIRST one into
              // running is what lets a RETRIED terminal step self-heal —
              // retry re-enqueues the task with the job still 'queued' (its
              // own failed->queued transition never touched running), and
              // queued -> needs_review is illegal. From 'running' (the
              // normal chain path) this advance is a legal no-op that does
              // NOT bump attempts; from 'queued' (retry) it does — the
              // documented once-per-run-entry contract.
              await advance(tx, payload.importJobId, { status: "running" });
              await advance(tx, payload.importJobId, {
                status: "needs_review",
              });
              return;
            }
            await chain(tx, payload.importJobId, next, {
              importJobId: payload.importJobId,
            });
          });
        },
      });
    },
  });
}
