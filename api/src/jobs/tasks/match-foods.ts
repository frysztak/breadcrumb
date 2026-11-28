/**
 * imports.match_foods (breadcrumb-2dn.20, T6 "match foods", DESIGN §4 crux):
 * wire the Foundation cascade (raz.20, T8 steps 1-6) into the pipeline for
 * every line the parser gave a food string.
 *
 * The cascade runs BATCHED (matchFoodsBatched): deterministic layers
 * (exact/alias/trigram/vector) for all lines first, then ONE LLM
 * disambiguation call covering every still-ambiguous line — an import with
 * 15 ambiguous ingredients makes exactly one model call, not 15 sequential
 * ones. Each line gets matchFood()'s inputs: the recipe's NOW-CURRENT
 * language (post translate-or-keep) and a short recipe context (title +
 * tags so far — usually just the title here, suggest_tags runs AFTER this
 * step) for the LLM disambiguation step.
 *
 * Lines whose food never resolved persist food_id NULL with match_state
 * 'unmatched' — never a guess ("an empty cell is recoverable, a wrong cell
 * is not"). Lines WITHOUT a parsed food string (the parser rejected them)
 * are skipped entirely: their food_id/match_state stay NULL/unmatched, and
 * nothing here can invent a match for a food that was never parsed.
 *
 * The review screen renders the outcome: matched lines show the food's
 * display name, unmatched lines persist with NULL food_id for the user to
 * fix or leave.
 *
 * Per-line via counters (exact/alias/trigram/vector/llm/created/none) are
 * aggregated and logged per import — the eval harness (2dn.17) drives the
 * matchFoodsBatched seam directly for per-import attribution.
 *
 * SECTION HEADINGS (2dn.23 audit decision): ingredient_lines.section is
 * deliberately never selected. matchFood()'s rawFoodString is food_text ONLY
 * — a heading must never leak into matching input, or the same recipe would
 * match differently when sectioned. Matching output is unaffected by the
 * presence of headings.
 */

import { and, asc, eq, isNotNull } from "drizzle-orm";

import type { AiProvider } from "../../ai/provider.js";
import { db } from "../../db/client.js";
import {
  ingredientLines,
  recipeTags,
  recipes,
  tags,
} from "../../db/schema/index.js";
import { chain } from "../../domain/jobs/state.js";
import {
  matchFoodsBatched,
  type BatchedMatchResult,
  type MatchVia,
} from "../../domain/foods/match.js";
import { logger } from "../../logger.js";
import { defineTask } from "../index.js";
import { IMPORT_ERROR_KEYS, PermanentError, runImportStep } from "../retry.js";
import { importJobPayloadSchema, loadImportJob } from "./imports.js";

export const matchFoodsTask = defineTask({
  name: "imports.match_foods",
  schema: importJobPayloadSchema,
  run: async ({ payload, helpers }) => {
    await runImportStep({
      jobId: payload.importJobId,
      helpers,
      run: () => matchFoods(payload.importJobId),
    });
  },
});

/** Per-import via counters for the eval harness (2dn.17) — one count per
 * MatchVia, over the lines that entered the cascade. */
export type MatchCounters = Record<MatchVia, number>;

export function countMatchVias(results: BatchedMatchResult[]): MatchCounters {
  const counters: MatchCounters = {
    exact: 0,
    alias: 0,
    trigram: 0,
    vector: 0,
    llm: 0,
    created: 0,
    none: 0,
  };
  for (const { result } of results) counters[result.via] += 1;
  return counters;
}

/** "title — tags: a, b" — the short recipe context the LLM disambiguation
 * step sees. Undefined when the recipe has neither title nor tags (the
 * cascade renders "(none)" then). */
export function buildRecipeContext(
  title: string,
  tagNames: string[],
): string | undefined {
  const parts: string[] = [];
  if (title.trim() !== "") parts.push(title.trim());
  if (tagNames.length > 0) parts.push(`tags: ${tagNames.join(", ")}`);
  return parts.length === 0 ? undefined : parts.join(" — ");
}

/** Exported for focused database-backed tests; production enters via the task. */
export async function matchFoods(
  jobId: string,
  opts: { provider?: AiProvider } = {},
): Promise<void> {
  const job = await loadImportJob(jobId);
  if (job.recipeId === null) {
    // Same user-facing outcome as a page with no recognisable recipe: the
    // import cannot produce a draft, and retrying from the inbox re-runs it
    // (same guard as parse_ingredients, which always runs before us).
    throw new PermanentError("the import has no recipe to match", {
      key: IMPORT_ERROR_KEYS.pageNoRecipe,
    });
  }
  const [recipe] = await db
    .select({ title: recipes.title, language: recipes.language })
    .from(recipes)
    .where(eq(recipes.id, job.recipeId))
    .limit(1);
  if (recipe === undefined) {
    throw new PermanentError("the import's recipe no longer exists", {
      key: IMPORT_ERROR_KEYS.pageNoRecipe,
    });
  }

  const lines = await db
    .select({ id: ingredientLines.id, foodText: ingredientLines.foodText })
    .from(ingredientLines)
    .where(
      and(
        eq(ingredientLines.recipeId, job.recipeId),
        isNotNull(ingredientLines.foodText),
      ),
    )
    .orderBy(asc(ingredientLines.position));

  if (lines.length === 0) {
    // Nothing to match: every line was rejected by the parser. Not an error
    // — the review screen shows the lines unmatched and the import chains
    // on. Defensive path for legacy jobs, same as parse_ingredients.
    logger.debug(
      { jobId, recipeId: job.recipeId },
      "match_foods skipped: no parsed food strings",
    );
    await db.transaction(async (tx) => {
      await chain(tx, job.id, "suggest_tags", { importJobId: job.id });
    });
    return;
  }

  // "Tags so far": suggest_tags runs AFTER this step, so this is usually
  // empty — the context is the title plus whatever is already attached.
  const tagRows = await db
    .select({ name: tags.name })
    .from(recipeTags)
    .innerJoin(tags, eq(recipeTags.tagId, tags.id))
    .where(eq(recipeTags.recipeId, job.recipeId))
    .orderBy(asc(tags.name));
  const recipeContext = buildRecipeContext(
    recipe.title,
    tagRows.map((tag) => tag.name),
  );

  // Cascade + persist in ONE transaction: the lazy creates and the line
  // updates commit with the step advance (chain), and the batch's candidate
  // reads see the same snapshot the creates commit on (the Foundation
  // contract — writes stay inside the caller's tx).
  const counters = await db.transaction(async (tx) => {
    const results = await matchFoodsBatched(
      lines.map((line) => ({ key: line.id, rawFoodString: line.foodText! })),
      {
        tx,
        recipeLanguage: recipe.language,
        recipeContext,
        userId: job.createdByUserId,
        jobId: job.id,
        provider: opts.provider,
      },
    );
    for (const {
      key,
      result,
      candidateFoodIds,
      candidateFoodNames,
    } of results) {
      await tx
        .update(ingredientLines)
        .set({
          foodId: result.foodId,
          matchState: result.matchState,
          candidateFoodIds,
          candidateFoodNames,
        })
        .where(eq(ingredientLines.id, key));
    }
    await chain(tx, job.id, "suggest_tags", { importJobId: job.id });
    return countMatchVias(results);
  });

  logger.info(
    { jobId, recipeId: job.recipeId, lines: lines.length, ...counters },
    "match_foods done",
  );
}
