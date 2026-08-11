import { z } from "zod";

import { createCaptureJob } from "../../domain/capture/ingest.js";
import { cancelJob } from "../../domain/jobs/state.js";
import { ownJob } from "./jobs.js";
import { IMPORT_ERROR_KEYS } from "../../jobs/retry.js";
import { protectedProcedure, t } from "../init.js";

/**
 * Capture ingest (breadcrumb-2dn.1, TECH_DESIGN T6, DESIGN §3) — the front
 * door of the import pipeline.
 *
 * Everything expensive is async: every procedure here inserts an import_jobs
 * row and enqueues its first pipeline task IN THE SAME TRANSACTION, then
 * returns { importJobId } immediately. No procedure in this router ever
 * calls a model; the ingest step's only job is persist input + create the
 * row + enqueue + return.
 *
 * Step wiring (the row's `step` is the task that is queued — the invariant
 * chain() and jobs.retry rely on):
 *
 *   fromUrl    -> step fetch    (the fetch task fetches + extracts)
 *   fromText   -> step structure (text input skips fetch entirely)
 *   /upload image -> step fetch (the fetch task runs vision extraction)
 *   /upload video -> no task    (fails fast — video import is not available)
 */
export const captureRouter = t.router({
  /**
   * Capture a recipe from a URL: validates the URL shape, inserts the job
   * row and enqueues the fetch task atomically, and returns the job id.
   * translate defaults to TRUE and is carried on the job row for every
   * downstream step.
   */
  fromUrl: protectedProcedure
    .input(
      z.object({
        // Perimeter validation for a field the fetch step will make outbound
        // requests from: only http(s) is allowed — zod's .url() accepts any
        // WHATWG-constructible URL (file://, ftp://, data:, …), which would
        // be an SSRF/local-file vector the moment fetch is implemented.
        url: z
          .string()
          .trim()
          .url()
          .refine(
            (url) => {
              const protocol = new URL(url).protocol;
              return protocol === "http:" || protocol === "https:";
            },
            "only http(s) URLs can be captured",
          ),
        translate: z.boolean().default(true),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const importJobId = await ctx.db.transaction(async (tx) =>
        createCaptureJob(tx, {
          userId: ctx.user.id,
          inputKind: "url",
          inputRef: input.url,
          translate: input.translate,
          step: "fetch",
        }),
      );
      return { importJobId };
    }),

  /**
   * Capture pasted text. The text is persisted on the row (import_jobs
   * reader_text) so the structure step can read it; fetch is skipped
   * entirely — the first task enqueued is structure.
   */
  fromText: protectedProcedure
    .input(
      z.object({
        text: z.string().trim().min(1).max(200_000),
        translate: z.boolean().default(true),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const importJobId = await ctx.db.transaction(async (tx) =>
        createCaptureJob(tx, {
          userId: ctx.user.id,
          inputKind: "text",
          readerText: input.text,
          translate: input.translate,
          step: "structure",
        }),
      );
      return { importJobId };
    }),

  /**
   * Cancel a queued capture: the job is marked failed with a "cancelled"
   * message (the inbox shows it like any other failure). Only QUEUED jobs
   * can be cancelled — cancelJob() re-checks the status UNDER THE ROW LOCK,
   * so a job that went running in the meantime (a race) is rejected with
   * CONFLICT rather than force-failed. The cancel is atomic: the same
   * transaction clears the job's step (a cancelled job is not retryable —
   * jobs.retry refuses step-less failures) and removes the still-pending
   * queue task, so nothing runs later against the failed row.
   */
  cancel: protectedProcedure
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const job = await ownJob(ctx, input.id);
      await ctx.db.transaction(async (tx) => {
        await cancelJob(
          tx,
          job.id,
          JSON.stringify({
            key: IMPORT_ERROR_KEYS.cancelled,
            text: "This import was cancelled.",
          }),
        );
      });
      return { ok: true };
    }),
});
