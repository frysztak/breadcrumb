import type { DbTx } from "../../db/client.js";
import { importJobBlobs, importJobs } from "../../db/schema/index.js";
import { AppError } from "../../errors.js";
import { enqueue, importJobKey } from "../../jobs/index.js";
import { taskNameForStep, type PipelineStep } from "../jobs/state.js";

/**
 * The ingest write (breadcrumb-2dn.1, TECH_DESIGN T6): create the
 * import_jobs row and enqueue its first pipeline task IN THE SAME
 * TRANSACTION. The job row and its queued work commit or roll back
 * together — a capture can never leave an orphan job (no work scheduled)
 * or an orphan task (work for a job that does not exist). All three capture
 * entry points (capture.fromUrl / capture.fromText tRPC, POST /api/upload)
 * go through this one function so the atomicity contract has a single
 * implementation.
 *
 * The row's `step` is set to the step whose task is enqueued — the same
 * invariant the worker's chain() maintains (step == the task that is queued
 * or running), which is what makes jobs.retry correct: it re-enqueues
 * taskNameForStep(step).
 */
export interface CreateCaptureJobInput {
  userId: string;
  inputKind: "url" | "image" | "text" | "video";
  /** The URL, or the original client filename (display only). */
  inputRef?: string | null;
  /** Pasted body for text captures — the structure step reads it from here. */
  readerText?: string | null;
  /** Content-addressed blob for image/video captures. */
  blobId?: string | null;
  /**
   * Every blob of a multi-photo capture, in page order (2dn.10): the first
   * entry also lands in import_jobs.blob_id (primary, back-compat); all
   * entries get an import_job_blobs row in the same transaction. Omit for
   * single-blob/text/url captures.
   */
  blobs?: string[];
  /** The capture translate toggle (DESIGN §3), carried on the job row so
   * every downstream step reads it from one place. */
  translate: boolean;
  /** The first pipeline step's task to enqueue. null creates the row with
   * NO enqueue — only the video fail-fast path uses it (the job is marked
   * failed in the same transaction instead of scheduling work). */
  step: PipelineStep | null;
}

export async function createCaptureJob(
  tx: DbTx,
  input: CreateCaptureJobInput,
): Promise<string> {
  const [row] = await tx
    .insert(importJobs)
    .values({
      createdByUserId: input.userId,
      inputKind: input.inputKind,
      inputRef: input.inputRef ?? null,
      readerText: input.readerText ?? null,
      blobId: input.blobId ?? null,
      translate: input.translate,
      step: input.step,
    })
    .returning({ id: importJobs.id });
  if (row === undefined) {
    // insert().returning() always yields the row on success; this is a
    // defensive branch for a driver-level surprise, not a normal path.
    // AppError INTERNAL keeps the message user-safe (it can reach the
    // response body on the tRPC and upload surfaces) and restores the
    // curated 500 the upload route used to send — no raw Error string is
    // ever surfaced to the client.
    throw new AppError("INTERNAL", "failed to create import job");
  }
  if (input.step !== null) {
    await enqueue(tx, taskNameForStep(input.step), { importJobId: row.id }, {
      jobKey: importJobKey(row.id),
    });
  }
  if (input.blobs !== undefined && input.blobs.length > 0) {
    await tx.insert(importJobBlobs).values(
      input.blobs.map((blobId, position) => ({
        importJobId: row.id,
        blobId,
        position,
      })),
    );
  }
  return row.id;
}
