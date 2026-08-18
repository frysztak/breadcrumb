/**
 * imports.dedupe (breadcrumb-2dn.8): last pipeline step. It compares only a
 * normalised web-source URL — never embeddings or recipe content. A duplicate
 * keeps the existing curated recipe intact, deletes this draft, and leaves the
 * import row pointing at the library copy for its notification/UI link.
 *
 * SECTION HEADINGS (2dn.23 audit decision): headings are display metadata and
 * must NOT change dedupe behaviour — not now (URL-only comparison) and not
 * later: if an ingredient-set comparison ever lands, it must key on the same
 * content fields as today, so a recipe split into sections dedupes identically
 * to the same recipe as one flat list.
 */

import { and, asc, eq, ne, sql } from "drizzle-orm";

import { db } from "../../db/client.js";
import { importJobs, recipes, sources } from "../../db/schema/index.js";
import { normaliseUrl } from "../../domain/import/normalise-url.js";
import { notify } from "../../domain/notifications/index.js";
import { advance } from "../../domain/jobs/state.js";
import { runImportStep } from "../retry.js";
import { defineTask } from "../index.js";
import { importJobPayloadSchema, loadImportJob } from "./imports.js";

export const dedupeTask = defineTask({
  name: "imports.dedupe",
  schema: importJobPayloadSchema,
  run: async ({ payload, helpers }) => {
    await runImportStep({
      jobId: payload.importJobId,
      helpers,
      run: () => dedupeImport(payload.importJobId),
    });
  },
});

/** Exported for focused database-backed tests; production enters via the task. */
export async function dedupeImport(jobId: string): Promise<void> {
  const job = await loadImportJob(jobId);
  if (job.recipeId === null) {
    // Compatibility for pre-structure pipeline retries. There is no draft to
    // expose, but the completed legacy job must still notify its owner.
    await db.transaction(async (tx) => {
      await advance(tx, job.id, { status: "needs_review" });
      await notify(tx, job.createdByUserId, "import_done", {
        jobId: job.id,
        recipeId: null,
      });
    });
    return;
  }
  const draftRecipeId = job.recipeId;

  await db.transaction(async (tx) => {
    // Lock our source first, then any matching source. The partial unique
    // index guarantees at most one existing winner per normalised URL.
    const [source] = await tx
      .select()
      .from(sources)
      .where(eq(sources.importJobId, job.id))
      .orderBy(asc(sources.capturedAt))
      .for("update")
      .limit(1);
    const normalisedUrl =
      source?.url === null || source?.url === undefined
        ? null
        : normaliseUrl(source.url);
    if (source === undefined || normalisedUrl === null) {
      await advance(tx, job.id, { status: "needs_review" });
      await notify(tx, job.createdByUserId, "import_done", {
        jobId: job.id,
        recipeId: job.recipeId,
      });
      return;
    }

    // Serialize first-time checks for this key. Without this lock, two absent
    // checks could both try to claim the partial unique index and one would
    // fail after doing the entire import. The unique index remains the durable
    // backstop; the lock avoids using an expected failed SQL statement as flow.
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${normalisedUrl}, 0))`,
    );
    const [existing] = await tx
      .select({ recipeId: sources.recipeId })
      .from(sources)
      .where(
        and(
          eq(sources.normalisedUrl, normalisedUrl),
          // A pre-pipeline source can have import_job_id NULL; exclude only
          // this source row, not every NULL-linked historical source.
          ne(sources.id, source.id),
        ),
      )
      .for("update")
      .limit(1);
    if (existing === undefined) {
      await tx
        .update(sources)
        .set({ normalisedUrl })
        .where(eq(sources.id, source.id));
      await advance(tx, job.id, { status: "needs_review" });
      await notify(tx, job.createdByUserId, "import_done", {
        jobId: job.id,
        recipeId: job.recipeId,
      });
      return;
    }

    const duplicateRecipeId = existing.recipeId!;
    // sources.recipe_id cascades on draft delete, so detach the job pointer
    // only after remembering the winner. The job's recipe_id becomes the link
    // the existing inbox UI opens for a duplicate.
    await tx.delete(recipes).where(eq(recipes.id, draftRecipeId));
    await tx
      .update(importJobs)
      .set({ recipeId: duplicateRecipeId })
      .where(eq(importJobs.id, job.id));
    await advance(tx, job.id, { status: "duplicate" });
    await notify(tx, job.createdByUserId, "import_duplicate", {
      jobId: job.id,
      recipeId: duplicateRecipeId,
    });
  });
}
