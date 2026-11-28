/**
 * imports.embed (breadcrumb-2dn.8, T7.2): write semantic vectors after tags
 * and food matching are complete. Embedding composition is intentionally
 * documented here because changing it requires a full backfill:
 *
 *   title + attached tag names + matched food display names + notes/steps
 *   summary (capped at 4,000 characters)
 *
 * This gives retrieval title/topic signals, ingredient semantics, and enough
 * preparation context without embedding an unbounded recipe document.
 *
 * SECTION HEADINGS (2dn.23 audit decision): EXCLUDED from the embedding
 * input. Headings are display structure, not content — folding them in would
 * change vectors for every existing recipe and force a full backfill for no
 * retrieval gain. If the composition ever changes, it must be a deliberate
 * contract change (see recipe docs), not an incidental side effect.
 */

import { and, asc, eq, sql } from "drizzle-orm";

import { embed } from "../../ai/embeddings.js";
import { db } from "../../db/client.js";
import {
  foods,
  ingredientLines,
  recipeTags,
  recipes,
  steps,
  tags,
} from "../../db/schema/index.js";
import { chain } from "../../domain/jobs/state.js";
import { logger } from "../../logger.js";
import { defineTask } from "../index.js";
import { PermanentError, runImportStep } from "../retry.js";
import { importJobPayloadSchema, loadImportJob } from "./imports.js";

export const EMBEDDING_SUMMARY_MAX_CHARS = 4_000;

export const embedTask = defineTask({
  name: "imports.embed",
  schema: importJobPayloadSchema,
  run: async ({ payload, helpers }) => {
    await runImportStep({
      jobId: payload.importJobId,
      helpers,
      run: () => embedImport(payload.importJobId),
    });
  },
});

/** Exported for focused database-backed tests; production enters via the task. */
export async function embedImport(
  jobId: string,
  opts: { embedInput?: (texts: string[]) => Promise<number[][] | null> } = {},
): Promise<void> {
  const job = await loadImportJob(jobId);
  if (job.recipeId === null) {
    // Compatibility for jobs created before the structure step existed. A
    // missing draft cannot gain semantic search data, but it must not strand
    // a legacy pipeline retry behind a non-essential capability.
    logger.debug({ jobId }, "embed skipped: import has no recipe");
    await db.transaction(async (tx) => {
      await chain(tx, job.id, "dedupe", { importJobId: job.id });
    });
    return;
  }

  const input = await embeddingInput(job.recipeId);
  const embedInput =
    opts.embedInput ??
    ((texts: string[]) =>
      embed(texts, { userId: job.createdByUserId, jobId: job.id }));
  const vectors = await embedInput([input]);
  if (vectors === null) {
    // No EMBEDDING_MODEL is a supported capability mode, not an error.
    logger.debug(
      { jobId, recipeId: job.recipeId },
      "embed skipped: provider unconfigured",
    );
  } else {
    const vector = vectors[0];
    if (vector === undefined || vector.length !== 1_024) {
      throw new PermanentError(
        "the embedding service returned an invalid vector",
      );
    }
    await db
      .update(recipes)
      .set({ embedding: vectorText(vector) })
      .where(eq(recipes.id, job.recipeId));

    // Foods newly created during match_foods have no vector yet. The cascade
    // may produce several lines for one food, so embed distinct names once.
    const createdFoods = await db
      .selectDistinct({ id: foods.id, displayName: foods.displayName })
      .from(ingredientLines)
      .innerJoin(foods, eq(ingredientLines.foodId, foods.id))
      .where(
        sql`${ingredientLines.recipeId} = ${job.recipeId} and ${foods.embedding} is null`,
      );
    if (createdFoods.length > 0) {
      const foodVectors = await embedInput(
        createdFoods.map((food) => food.displayName),
      );
      if (foodVectors === null) {
        logger.debug(
          { jobId, count: createdFoods.length },
          "food embedding skipped: provider unconfigured",
        );
      } else {
        if (
          foodVectors.length !== createdFoods.length ||
          foodVectors.some((vector) => vector.length !== 1_024)
        ) {
          throw new PermanentError(
            "the embedding service returned an invalid vector",
          );
        }
        await db.transaction(async (tx) => {
          for (const [index, food] of createdFoods.entries()) {
            await tx
              .update(foods)
              .set({ embedding: vectorText(foodVectors[index]!) })
              .where(eq(foods.id, food.id));
          }
        });
      }
    }
  }

  await db.transaction(async (tx) => {
    await chain(tx, job.id, "dedupe", { importJobId: job.id });
  });
}

/** See the module documentation for the stable composition contract. */
export async function embeddingInput(recipeId: string): Promise<string> {
  const [recipe] = await db
    .select({ title: recipes.title, notes: recipes.notes })
    .from(recipes)
    .where(eq(recipes.id, recipeId))
    .limit(1);
  if (recipe === undefined) throw new PermanentError("recipe not found");

  const [tagRows, foodRows, stepRows] = await Promise.all([
    db
      .select({ name: tags.name })
      .from(recipeTags)
      .innerJoin(tags, eq(recipeTags.tagId, tags.id))
      .where(eq(recipeTags.recipeId, recipeId))
      .orderBy(asc(tags.name)),
    db
      .selectDistinct({ displayName: foods.displayName })
      .from(ingredientLines)
      .innerJoin(foods, eq(ingredientLines.foodId, foods.id))
      .where(
        and(
          eq(ingredientLines.recipeId, recipeId),
          eq(ingredientLines.matchState, "matched"),
        ),
      )
      .orderBy(asc(foods.displayName)),
    db
      // Section headings (2dn.23) are deliberately NOT selected: metadata,
      // excluded from the embedding input (see module contract).
      .select({ text: steps.text })
      .from(steps)
      .where(eq(steps.recipeId, recipeId))
      .orderBy(asc(steps.position)),
  ]);

  const summary = [recipe.notes, ...stepRows.map((step) => step.text)]
    .filter((part): part is string => part !== null && part.trim() !== "")
    .join("\n")
    .slice(0, EMBEDDING_SUMMARY_MAX_CHARS);
  return [
    `Title: ${recipe.title}`,
    `Tags: ${tagRows.map((tag) => tag.name).join(", ")}`,
    `Foods: ${foodRows.map((food) => food.displayName).join(", ")}`,
    `Summary: ${summary}`,
  ].join("\n");
}

function vectorText(vector: number[]): string {
  return `[${vector.join(",")}]`;
}
