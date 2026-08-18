import { eq } from "drizzle-orm";

import type { DbTx } from "../../db/client.js";
import {
  importJobs,
  ingredientLines,
  recipeImages,
  recipes,
  sources,
  steps,
  type ImportJob,
  type Source,
} from "../../db/schema/index.js";
import type { RecipeDraft } from "../../domain/import/schemas.js";
import { normaliseSection } from "../../domain/recipes/schemas.js";
import { chain } from "../../domain/jobs/state.js";

/**
 * The single write path for a first recipe draft (breadcrumb-2dn.4,
 * breadcrumb-2dn.9). Both the structure step (reader text / JSON-LD) and the
 * vision step (image transcription) persist their draft EXACTLY through this
 * function — the rows they produce must be indistinguishable downstream
 * (translate/parse/match_foods consume the same tables).
 *
 * Runs inside the caller's transaction: recipe + steps + ingredient lines +
 * source linkage + recipe images + job linkage + chain to the next step
 * commit atomically (T6).
 */
export async function persistDraft(opts: {
  tx: DbTx;
  job: Pick<ImportJob, "id" | "createdByUserId" | "translate">;
  /** undefined only for text captures (structure step) — no sources row. */
  source?: Pick<Source, "id">;
  draft: RecipeDraft;
  /** Recipe gallery blobs in position order; [0] becomes the main image. */
  imageBlobIds: string[];
  /** The step the draft feeds next — decided by the caller (job.translate). */
  nextStep: "translate" | "parse_ingredients";
}): Promise<void> {
  const { tx, job, source, draft, imageBlobIds, nextStep } = opts;

  const [recipe] = await tx
    .insert(recipes)
    .values({
      title: draft.title,
      language: draft.language,
      servings: draft.servings === null ? null : String(draft.servings),
      notes: draft.notes,
      state: "draft",
      importedByUserId: job.createdByUserId,
    })
    .returning({ id: recipes.id });
  if (recipe === undefined) {
    throw new Error("persistDraft: recipe insert returned no row");
  }

  await tx.insert(steps).values(
    draft.steps.map((step, position) => ({
      recipeId: recipe.id,
      position,
      text: step.text,
      // Section headings persist like any other draft field; their EXTRACTION
      // from sources is 2dn.24's job.
      section: normaliseSection(step.section),
    })),
  );
  await tx.insert(ingredientLines).values(
    draft.ingredients.map((ingredient, position) => ({
      recipeId: recipe.id,
      position,
      rawText: ingredient.rawText,
      section: normaliseSection(ingredient.section),
      quantityMin: null,
      quantityMax: null,
      quantityRaw: null,
      unit: null,
      foodId: null,
      prepNote: null,
      matchState: "unmatched" as const,
    })),
  );

  if (source !== undefined) {
    await tx
      .update(sources)
      .set({ recipeId: recipe.id })
      .where(eq(sources.id, source.id));
  }

  if (imageBlobIds.length > 0) {
    const inserted = await tx
      .insert(recipeImages)
      .values(
        imageBlobIds.map((blobId, position) => ({
          recipeId: recipe.id,
          blobId,
          position,
        })),
      )
      .returning({ id: recipeImages.id });
    const mainImage = inserted[0];
    if (mainImage === undefined) {
      throw new Error("persistDraft: recipe image insert returned no row");
    }
    await tx
      .update(recipes)
      .set({ mainImageId: mainImage.id })
      .where(eq(recipes.id, recipe.id));
  }

  await tx
    .update(importJobs)
    .set({ recipeId: recipe.id })
    .where(eq(importJobs.id, job.id));
  await chain(tx, job.id, nextStep, { importJobId: job.id });
}
