import { and, eq, isNotNull } from "drizzle-orm";

import type { DbTx } from "../../db/client.js";
import { importJobBlobs, importJobs, sources } from "../../db/schema/index.js";
import { AppError } from "../../errors.js";
import { enqueue, importJobKey } from "../../jobs/index.js";
import { isInstagramMediaUrl } from "../import/instagram.js";
import { isYouTubeVideoUrl } from "../import/youtube.js";
import { normaliseUrl } from "../import/normalise-url.js";
import { advance, taskNameForStep, type PipelineStep } from "../jobs/state.js";
import { notify } from "../notifications/index.js";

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
   * NO enqueue — used by terminal ingest-time outcomes such as a duplicate
   * URL and legacy unsupported-video uploads. */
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
    await enqueue(
      tx,
      taskNameForStep(input.step),
      { importJobId: row.id },
      {
        jobKey: importJobKey(row.id),
      },
    );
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

/** The capture.fromUrl tRPC input (the URL was perimeter-validated there). */
export interface CreateUrlCaptureJobInput {
  userId: string;
  url: string;
  translate: boolean;
}

export interface UrlCaptureJobResult {
  importJobId: string;
  /** The existing library recipe when the normalised URL was already
   * imported (no pipeline was enqueued); null when the pipeline runs. */
  duplicateRecipeId: string | null;
}

/**
 * The URL ingest write with the cheap dedupe lookup (breadcrumb-2dn.18).
 * Recognised Instagram and YouTube video URLs use the social-video branch;
 * every other HTTP(S) URL uses the web fetch branch.
 *
 * Before any fetch/extraction/model work is scheduled, the normalised URL
 * is looked up against sources.normalised_url (the same key the final
 * dedupe step and the unique index use). On a hit the job row is created
 * with NO enqueued task and closed as duplicate in the same transaction,
 * pointing at the existing recipe (recipe_id) and notifying
 * import_duplicate — the inbox renders it exactly like a pipeline-end
 * duplicate, and the pipeline never runs.
 *
 * The lookup is a plain read, deliberately unlocked: at ingest this job has
 * no source row yet, so nothing can violate the unique index here. The
 * races the lock in the dedupe task serializes (two first-time imports of
 * the same URL) simply both run the pipeline and the final dedupe step —
 * kept as the backstop, per the issue contract — resolves them.
 *
 * Sources without a linked recipe (recipe_id NULL: pre-pipeline captures)
 * never trigger the shortcut — there is no recipe to return, so the
 * pipeline runs and the final dedupe step decides.
 */
export async function createUrlCaptureJob(
  tx: DbTx,
  input: CreateUrlCaptureJobInput,
): Promise<UrlCaptureJobResult> {
  const isVideoUrl =
    isInstagramMediaUrl(input.url) || isYouTubeVideoUrl(input.url);
  const inputKind = isVideoUrl ? "video" : "url";
  const firstStep: PipelineStep = isVideoUrl ? "video_fetch" : "fetch";
  const normalised = normaliseUrl(input.url);
  const existing =
    normalised === null
      ? undefined
      : (
          await tx
            .select({ recipeId: sources.recipeId })
            .from(sources)
            .where(
              and(
                eq(sources.normalisedUrl, normalised),
                isNotNull(sources.recipeId),
              ),
            )
            .limit(1)
        )[0];

  if (existing !== undefined) {
    const duplicateRecipeId = existing.recipeId!;
    // step null: no task is enqueued, and a duplicate job has no retryable
    // step, same rule as a cancelled or legacy fail-fast video upload.
    const importJobId = await createCaptureJob(tx, {
      userId: input.userId,
      inputKind,
      inputRef: input.url,
      translate: input.translate,
      step: null,
    });
    // The same linkage the pipeline-end dedupe writes: the inbox's
    // "open library copy" button and the import_duplicate notification
    // both resolve through recipe_id.
    await tx
      .update(importJobs)
      .set({ recipeId: duplicateRecipeId })
      .where(eq(importJobs.id, importJobId));
    await advance(tx, importJobId, { status: "duplicate" });
    await notify(tx, input.userId, "import_duplicate", {
      jobId: importJobId,
      recipeId: duplicateRecipeId,
    });
    return { importJobId, duplicateRecipeId };
  }

  const importJobId = await createCaptureJob(tx, {
    userId: input.userId,
    inputKind,
    inputRef: input.url,
    translate: input.translate,
    step: firstStep,
  });
  return { importJobId, duplicateRecipeId: null };
}
