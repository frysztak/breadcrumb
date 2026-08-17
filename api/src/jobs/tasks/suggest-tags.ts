/**
 * imports.suggest_tags (breadcrumb-2dn.21, T6 "suggest tags", DESIGN §5):
 * tag suggestion with existing-tag reuse — the cheapest point at which tag
 * sprawl is attacked.
 *
 * The CHEAP model sees the recipe content (title + parsed food strings +
 * bounded steps summary) in its NOW-CURRENT language together with the
 * INSTANCE'S existing tag list, and is instructed to REUSE before
 * inventing. When the instance has more tags than fit in the prompt, the
 * context carries the most-used MAX_EXISTING_TAG_CONTEXT tags by
 * usageCount plus any whose name fits a window of the title (pg_trgm
 * word_similarity) — the reuse signal survives on a busy instance, and
 * this step is the one place where skipping that context to save tokens
 * is NOT allowed.
 *
 * The model's output is a proposal, never truth: every returned tag is
 * resolved through resolveTags(), which normalises (casefold + trim +
 * accent-fold — the shared fold in domain/tags/normalise.ts) against
 * tags.normalised_name and reuses the existing row on a match, only then
 * creating a new tag. So "obiad" is reused and a capital "Obiad " cannot
 * mint a second row. The resolved tags are attached to the DRAFT recipe
 * (recipe_tags) — the review screen is where the user accepts or removes
 * them — and the import chains to embed.
 *
 * Hard caps from the issue contract: at most 8 tags, each at most 40
 * characters — enforced by the SAME Zod schema the provider's
 * structured-output mode receives, so an over-limit reply is a schema
 * violation, not a silent truncation. The 8-tag cap is a property of the
 * DRAFT, not of one model reply: the queue is at-least-once, so the attach
 * counts what is already on the recipe inside the transaction and tops it
 * up to 8 — a re-delivered task can replace nothing, never push the draft
 * past the cap.
 *
 * Failure policy: tags are garnish, not crux. A missing cheap model
 * (MODEL_NOT_CONFIGURED) or a reply that still violates the schema after
 * the repair retry (VALIDATION) leaves the draft untagged, logs a warning,
 * and the pipeline moves on — a dead import over optional metadata would
 * strand the recipe itself. Provider/network failures still propagate to
 * the retry policy.
 */

import { and, asc, count, desc, eq, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";

import { suggestTagsSystemPrompt } from "../../ai/prompts/suggest-tags.js";
import type { AiProvider } from "../../ai/provider.js";
import { callStructured } from "../../ai/structured.js";
import { db } from "../../db/client.js";
import {
  ingredientLines,
  recipeTags,
  recipes,
  steps,
  tags,
} from "../../db/schema/index.js";
import { chain } from "../../domain/jobs/state.js";
import { resolveTags } from "../../domain/recipes/tags.js";
import { AppError } from "../../errors.js";
import { logger } from "../../logger.js";
import { defineTask } from "../index.js";
import { IMPORT_ERROR_KEYS, PermanentError, runImportStep } from "../retry.js";
import { importJobPayloadSchema, loadImportJob } from "./imports.js";

/** Issue contract: never more than 8 tags on a draft. */
export const MAX_SUGGESTED_TAGS = 8;
/** Issue contract: each tag at most 40 characters. */
export const MAX_TAG_CHARS = 40;
/** Existing-tag prompt context: the most-used N tags by usageCount. */
export const MAX_EXISTING_TAG_CONTEXT = 200;
/** word_similarity floor: a tag whose name fits a window of the title
 * ("bigos" for "Bigos z kapustą") joins the prompt context even when its
 * usage count would not. */
export const TITLE_TAG_SIMILARITY = 0.3;/** Bounded steps summary — enough preparation context for tags like
 * "quick", never an unbounded recipe document. */
export const STEPS_SUMMARY_MAX_CHARS = 2_000;
/** The first N parsed food strings carry the recipe's substance. */
export const MAX_INGREDIENT_CONTEXT = 40;

export const suggestedTagsSchema = z.object({
  tags: z
    .array(z.string().min(1).max(MAX_TAG_CHARS))
    .max(MAX_SUGGESTED_TAGS),
});
export type SuggestedTags = z.infer<typeof suggestedTagsSchema>;

export const suggestTagsTask = defineTask({
  name: "imports.suggest_tags",
  schema: importJobPayloadSchema,
  run: async ({ payload, helpers }) => {
    await runImportStep({
      jobId: payload.importJobId,
      helpers,
      run: () => suggestTags(payload.importJobId),
    });
  },
});

export interface ExistingTag {
  id: string;
  /** The rendered name — what the model must reuse verbatim. */
  name: string;
  /** The key resolveTags() matches on — what "reuse" means. */
  normalisedName: string;
  usageCount: number;
}

/** Same aggregate as the tags router's list (raz.17): count over the LEFT
 * JOIN, not a correlated subquery. */
const usageCountExpr = sql<number>`count(${sql.raw(`"recipe_tags"."tag_id"`)})::int`;

/**
 * The instance's existing-tag context for the prompt: the most-used
 * MAX_EXISTING_TAG_CONTEXT tags by usageCount PLUS any whose name fits a
 * window of the title, deduped by id. Deterministic order: usage desc,
 * then name asc.
 *
 * The title match is pg_trgm word_similarity(needle, haystack): the whole
 * FIRST argument must fit a continuous window of the SECOND — the short
 * tag name goes first, the long title second (inverted, the score divides
 * by the title's trigram count and dies on realistic titles). The tag's
 * normalised_name is already accent-folded; the title is folded through
 * immutable_unaccent.
 */
export async function selectExistingTagShortlist(
  title: string,
): Promise<ExistingTag[]> {
  const mostUsed = db
    .select({
      id: tags.id,
      name: tags.name,
      normalisedName: tags.normalisedName,
      usageCount: usageCountExpr,
    })
    .from(tags)
    .innerJoin(recipeTags, eq(recipeTags.tagId, tags.id))
    .groupBy(tags.id, tags.name, tags.normalisedName)
    .orderBy(desc(usageCountExpr), asc(tags.name), asc(tags.id))
    .limit(MAX_EXISTING_TAG_CONTEXT);

  const trimmedTitle = title.trim();
  const titleSimilar =
    trimmedTitle === ""
      ? []
      : db
          .select({
            id: tags.id,
            name: tags.name,
            normalisedName: tags.normalisedName,
            usageCount: usageCountExpr,
          })
          .from(tags)
          .leftJoin(recipeTags, eq(recipeTags.tagId, tags.id))
          .where(
            sql`word_similarity(${tags.normalisedName}, immutable_unaccent(${trimmedTitle})) >= ${TITLE_TAG_SIMILARITY}`,
          )
          .groupBy(tags.id, tags.name, tags.normalisedName);

  const [byUsage, byTitle] = await Promise.all([mostUsed, titleSimilar]);

  const merged = new Map<string, ExistingTag>();
  for (const tag of [...byUsage, ...byTitle]) {
    const existing = merged.get(tag.id);
    if (existing === undefined || existing.usageCount < tag.usageCount) {
      merged.set(tag.id, tag);
    }
  }
  return [...merged.values()].sort(
    (a, b) => b.usageCount - a.usageCount || a.name.localeCompare(b.name),
  );
}

export interface SuggestTagsInput {
  title: string;
  /** ISO 639-1 or null ("unknown" in the prompt, same as the parser). */
  language: string | null;
  /** Parsed food strings (food_text), in line order. */
  ingredients: string[];
  /** Bounded steps summary ("" when the recipe has no steps). */
  stepsSummary: string;
  /** The instance's existing tag names (already shortlisted). */
  existingTagNames: string[];
}

/** The user message: recipe content in the recipe's language, then the
 * reuse context. Exported for prompt assertions in tests. */
export function buildSuggestTagsPrompt(input: SuggestTagsInput): string {
  const lines = [
    input.language === null
      ? "Recipe language: unknown"
      : `Recipe language: ${input.language}`,
    `Title: ${input.title}`,
  ];
  if (input.ingredients.length > 0) {
    lines.push(
      "Ingredients:",
      ...input.ingredients.map((food, index) => `${index + 1}. ${food}`),
    );
  }
  if (input.stepsSummary !== "") {
    lines.push(`Steps summary: ${input.stepsSummary}`);
  }
  if (input.existingTagNames.length > 0) {
    lines.push(
      "Existing tags (REUSE verbatim when one fits):",
      ...input.existingTagNames.map((name) => `- ${name}`),
    );
  } else {
    lines.push("Existing tags: (none)");
  }
  lines.push(
    `Suggest up to ${MAX_SUGGESTED_TAGS} tags for this recipe in the recipe's language.`,
  );
  return lines.join("\n");
}

/**
 * The model call + schema validation without DB access — the seam the eval
 * harness drives directly (2dn.17). Returns the model's tags verbatim;
 * normalisation and reuse happen in suggestTags' resolveTags step.
 */
export async function suggestTagsFromContent(
  input: SuggestTagsInput,
  opts: { provider?: AiProvider; userId?: string; jobId?: string } = {},
): Promise<string[]> {
  const result = await callStructured({
    task: "cheap",
    schema: suggestedTagsSchema,
    system: suggestTagsSystemPrompt(),
    user: buildSuggestTagsPrompt(input),
    userId: opts.userId,
    jobId: opts.jobId,
    provider: opts.provider,
  });
  return result.tags;
}

/** Capability failures skip the step (logged, import continues untagged);
 * anything else propagates to the retry policy. */
function isSkippableTagFailure(err: unknown): boolean {
  return err instanceof AppError &&
    (err.appCode === "MODEL_NOT_CONFIGURED" ||
      err.appCode === "VALIDATION");
}

/** Exported for focused database-backed tests; production enters via the task. */
export async function suggestTags(
  jobId: string,
  opts: { provider?: AiProvider } = {},
): Promise<void> {
  const job = await loadImportJob(jobId);
  if (job.recipeId === null) {
    // Same user-facing outcome as a page with no recognisable recipe: the
    // import cannot produce a draft, and retrying from the inbox re-runs it
    // (same guard as the steps before us).
    throw new PermanentError("the import has no recipe to tag", {
      key: IMPORT_ERROR_KEYS.pageNoRecipe,
    });
  }
  const [recipe] = await db
    .select({
      id: recipes.id,
      title: recipes.title,
      language: recipes.language,
    })
    .from(recipes)
    .where(eq(recipes.id, job.recipeId))
    .limit(1);
  if (recipe === undefined) {
    throw new PermanentError("the import's recipe no longer exists", {
      key: IMPORT_ERROR_KEYS.pageNoRecipe,
    });
  }

  const [ingredientRows, stepRows, shortlist] = await Promise.all([
    db
      .select({ foodText: ingredientLines.foodText })
      .from(ingredientLines)
      .where(
        and(
          eq(ingredientLines.recipeId, job.recipeId),
          isNotNull(ingredientLines.foodText),
        ),
      )
      .orderBy(asc(ingredientLines.position))
      .limit(MAX_INGREDIENT_CONTEXT),
    db
      .select({ text: steps.text })
      .from(steps)
      .where(eq(steps.recipeId, job.recipeId))
      .orderBy(asc(steps.position)),
    selectExistingTagShortlist(recipe.title),
  ]);

  const stepsSummary = stepRows
    .map((step) => step.text)
    .join("\n")
    .slice(0, STEPS_SUMMARY_MAX_CHARS);

  let names: string[] = [];
  try {
    names = await suggestTagsFromContent(
      {
        title: recipe.title,
        language: recipe.language,
        ingredients: ingredientRows
          .map((line) => line.foodText)
          .filter((food): food is string => food !== null),
        stepsSummary,
        existingTagNames: shortlist.map((tag) => tag.name),
      },
      { provider: opts.provider, userId: job.createdByUserId, jobId: job.id },
    );
  } catch (err) {
    if (isSkippableTagFailure(err)) {
      logger.warn(
        { jobId, recipeId: job.recipeId, err },
        "suggest_tags skipped: tag suggestion unavailable (import continues untagged)",
      );
    } else {
      throw err;
    }
  }

  // Reuse/create + attach + step advance in ONE transaction: a rolled-back
  // attach never leaves a dangling embed enqueue.
  const attached = await db.transaction(async (tx) => {
    // The 8-tag cap is a property of the DRAFT: the queue is at-least-once,
    // so a re-delivered task counts what is already attached and tops it up
    // instead of appending a second batch. Slice BEFORE resolveTags so a
    // trimmed batch cannot mint tag rows that never get attached.
    const [existing] = await tx
      .select({ count: count(recipeTags.tagId) })
      .from(recipeTags)
      .where(eq(recipeTags.recipeId, recipe.id));
    const remaining = Math.max(
      0,
      MAX_SUGGESTED_TAGS - (existing?.count ?? 0),
    );
    const resolved =
      remaining > 0 ? await resolveTags(tx, names.slice(0, remaining)) : [];
    let inserted = 0;
    if (resolved.length > 0) {
      // returning() lists only the rows actually inserted, so the log below
      // is the truth even when the model re-suggests an attached tag.
      const rows = await tx
        .insert(recipeTags)
        .values(
          resolved.map((tag) => ({ recipeId: recipe.id, tagId: tag.id })),
        )
        // The model may suggest a tag already on the draft — attach, don't
        // duplicate.
        .onConflictDoNothing()
        .returning({ tagId: recipeTags.tagId });
      inserted = rows.length;
    }
    await chain(tx, job.id, "embed", { importJobId: job.id });
    return inserted;
  });

  logger.info(
    { jobId, recipeId: job.recipeId, suggested: names.length, attached },
    "suggest_tags done",
  );
}
