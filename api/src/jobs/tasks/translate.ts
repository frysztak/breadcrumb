/**
 * imports.translate (breadcrumb-2dn.5, T6 "translate", DESIGN §3/§7): the
 * optional translate-at-import step — the user's lever for a unilingual
 * library. Runs ONLY when import_jobs.translate is true AND the detected
 * recipe language differs from config.PRIMARY_LANGUAGE; either condition
 * false means the step is SKIPPED entirely (chained past, never failed).
 *
 * One structured call translates title, notes, every step text, every
 * ingredient line's raw_text, and distinct section headings (when present)
 * into the instance primary language. The response schema mirrors the input
 * shape exactly and enforces, per call:
 *
 *  - array lengths equal to the input counts (a merge/drop is a schema
 *    violation, so the gateway's repair retry engages);
 *  - echoed indices (every line repeats its input position, so a REORDER
 *    is a schema violation too);
 *  - non-blank strings, and notes nullability matching the input (blank
 *    text or an invented/dropped notes value is a schema violation).
 *
 * A DETERMINISTIC layer then compares the numeric tokens of every input
 * line against its translation: quantities must survive verbatim ("2 tbsp"
 * must never become "30 ml"). A mismatch gets ONE repair call feeding the
 * violation back; a second mismatch fails the step permanently with a
 * user-readable message. Nothing is persisted until validation passes.
 *
 * ORIGINAL PROSE IS NOT RETAINED (decided, T6): the translated text
 * REPLACES the recipe's fields in one transaction, and recipes.language is
 * set to the TARGET language. Every downstream step (parse, match, tags)
 * then runs over translated text and mints foods in the target language.
 * The untouched source remains in sources.reader_text / structured_data —
 * this step never touches the sources table. The persistence transaction
 * re-checks recipes.version under lock: a concurrent edit made while the
 * model call was in flight fails the step (translateRace) instead of
 * clobbering it.
 *
 * Cost: one extra LLM call per import, recorded in ai_usage under
 * task='translate'.
 *
 * SECTION HEADINGS (2dn.25): distinct non-null headings are sent once in a
 * third index-echo batch. They are mapped back to every ingredient/step row
 * by their original trimmed string. Numeric-token validation deliberately
 * applies only to ingredient and step prose, never to short headings.
 */

import { asc, eq } from "drizzle-orm";
import { z } from "zod";

import {
  translateSystemPrompt,
  translateUserText,
} from "../../ai/prompts/translate.js";
import type { AiProvider } from "../../ai/provider.js";
import { callStructured } from "../../ai/structured.js";
import { config } from "../../config.js";
import { db, type DbTx } from "../../db/client.js";
import { ingredientLines, recipes, steps } from "../../db/schema/index.js";
import { chain } from "../../domain/jobs/state.js";
import { normaliseSection } from "../../domain/recipes/schemas.js";
import { AppError } from "../../errors.js";
import { logger } from "../../logger.js";
import { defineTask } from "../index.js";
import { IMPORT_ERROR_KEYS, PermanentError, runImportStep } from "../retry.js";
import { importJobPayloadSchema, loadImportJob } from "./imports.js";

/** The model's response for one recipe — the RecipeDraft shape minus the
 * fields this step never touches (language is forced by the step itself,
 * servings remain source text and are never translated). Every line carries the
 * ECHOED input index (1-based), which the per-call schema checks against
 * its array position. */
export interface TranslatedFields {
  title: string;
  notes: string | null;
  ingredients: Array<{ index: number; rawText: string }>;
  steps: Array<{ index: number; text: string }>;
  /** Present only when the input contains one or more section headings. */
  sections?: Array<{ index: number; text: string }>;
}

/**
 * Numeric tokens of one line: integers/decimals (dot or comma separator)
 * and vulgar-fraction glyphs, sorted. Extraction is deliberately strict —
 * the translation must keep numbers in their ORIGINAL text form, so a
 * dropped, converted, or restyled token ("2" -> "30", "1/2" -> "½") shows
 * up as a mismatch.
 */
const NUMBER_TOKEN = /[0-9]+(?:[.,][0-9]+)?|[¼-¾⅐-⅞]/g;

export function numericTokens(text: string): string[] {
  return (text.match(NUMBER_TOKEN) ?? []).sort();
}

/** The first ingredient/step line whose numeric tokens changed, described
 * for a repair prompt / log line; null when every line survived. */
export function firstQuantityMismatch(
  input: { ingredients: string[]; steps: string[] },
  translated: TranslatedFields,
): string | null {
  for (const [index, source] of input.ingredients.entries()) {
    const got = numericTokens(translated.ingredients[index]!.rawText);
    if (numericTokens(source).join("|") !== got.join("|")) {
      return `ingredient line ${index + 1} "${source}" was translated to "${
        translated.ingredients[index]!.rawText
      }" — quantities/numbers must stay in their original text form`;
    }
  }
  for (const [index, source] of input.steps.entries()) {
    const got = numericTokens(translated.steps[index]!.text);
    if (numericTokens(source).join("|") !== got.join("|")) {
      return `step ${index + 1} "${source}" was translated to "${
        translated.steps[index]!.text
      }" — quantities/numbers must stay in their original text form`;
    }
  }
  return null;
}

export const translateTask = defineTask({
  name: "imports.translate",
  schema: importJobPayloadSchema,
  run: async ({ payload, helpers }) => {
    await runImportStep({
      jobId: payload.importJobId,
      helpers,
      run: () => translateImport(payload.importJobId),
    });
  },
});

/** Exported for focused database-backed tests; production enters via the task. */
export async function translateImport(
  jobId: string,
  opts: { provider?: AiProvider } = {},
): Promise<void> {
  const job = await loadImportJob(jobId);
  if (job.recipeId === null) {
    // Same user-facing outcome as the other "no draft" failures: the import
    // cannot be translated, and retrying from the inbox re-runs the step.
    throw new PermanentError("the import has no recipe to translate", {
      key: IMPORT_ERROR_KEYS.pageNoRecipe,
    });
  }
  const recipeId = job.recipeId;

  const [recipe] = await db
    .select({
      title: recipes.title,
      language: recipes.language,
      notes: recipes.notes,
      version: recipes.version,
    })
    .from(recipes)
    .where(eq(recipes.id, recipeId))
    .limit(1);
  if (recipe === undefined) {
    throw new PermanentError("the import's recipe no longer exists", {
      key: IMPORT_ERROR_KEYS.pageNoRecipe,
    });
  }

  const [stepRows, lineRows] = await Promise.all([
    db
      .select({ id: steps.id, text: steps.text, section: steps.section })
      .from(steps)
      .where(eq(steps.recipeId, recipeId))
      .orderBy(asc(steps.position)),
    db
      .select({
        id: ingredientLines.id,
        rawText: ingredientLines.rawText,
        section: ingredientLines.section,
      })
      .from(ingredientLines)
      .where(eq(ingredientLines.recipeId, recipeId))
      .orderBy(asc(ingredientLines.position)),
  ]);

  // Skip conditions (issue contract): translate=off keeps the source
  // language untouched, and a recipe already in the primary language has
  // nothing to gain from a call. Either way the step is skipped, not failed.
  if (!job.translate || recipe.language === config.PRIMARY_LANGUAGE) {
    logger.debug(
      { jobId, recipeId, translate: job.translate },
      "translate skipped: toggle off or recipe already in primary language",
    );
    await db.transaction(async (tx) => {
      await chain(tx, job.id, "parse_ingredients", { importJobId: job.id });
    });
    return;
  }

  // translate=on always translates the WHOLE recipe — including a legacy
  // row with no steps/lines (title and notes are still translated, and the
  // language stamped). Partially stamping the language without translating
  // the visible text would corrupt the library.
  const sectionNames = distinctSectionNames(
    lineRows.map((line) => line.section),
    stepRows.map((step) => step.section),
  );
  const translated = await translateRecipe(
    {
      title: recipe.title,
      notes: recipe.notes,
      ingredients: lineRows.map((line) => line.rawText),
      steps: stepRows.map((step) => step.text),
      sections: sectionNames,
    },
    config.PRIMARY_LANGUAGE,
    {
      provider: opts.provider,
      userId: job.createdByUserId,
      jobId: job.id,
    },
  );

  const translatedSectionBySource = new Map<string, string | null>();
  for (const [index, source] of sectionNames.entries()) {
    const translatedSection = translated.sections?.[index];
    if (translatedSection !== undefined) {
      translatedSectionBySource.set(
        source,
        normaliseSection(translatedSection.text),
      );
    }
  }

  await db.transaction(async (tx) => {
    await setTranslatedRecipe(tx, recipeId, translated, recipe.version);
    for (const [index, step] of stepRows.entries()) {
      await tx
        .update(steps)
        .set({
          text: translated.steps[index]!.text,
          section: translatedSection(step.section, translatedSectionBySource),
        })
        .where(eq(steps.id, step.id));
    }
    for (const [index, line] of lineRows.entries()) {
      await tx
        .update(ingredientLines)
        .set({
          rawText: translated.ingredients[index]!.rawText,
          section: translatedSection(line.section, translatedSectionBySource),
        })
        .where(eq(ingredientLines.id, line.id));
    }
    await chain(tx, job.id, "parse_ingredients", { importJobId: job.id });
  });

  logger.info(
    { jobId, recipeId, language: config.PRIMARY_LANGUAGE },
    "translate done",
  );
}

/**
 * The model call + deterministic quantity validation, without DB access —
 * the seam tests drive directly. Schema-level contracts (lengths, echoed
 * indices, non-blank text, notes nullability) engage the gateway's own
 * repair retry; the numeric-token comparison below runs on a schema-valid
 * response and gets exactly ONE repair call of its own.
 */
export async function translateRecipe(
  input: {
    title: string;
    notes: string | null;
    ingredients: string[];
    steps: string[];
    sections?: string[];
  },
  targetLanguage: string,
  opts: { provider?: AiProvider; userId?: string; jobId?: string } = {},
): Promise<TranslatedFields> {
  const recipeInput = { ...input, sections: input.sections ?? [] };
  const schema = translateSchema(recipeInput);
  const user = translateUserText({ ...recipeInput, targetLanguage });
  const system = translateSystemPrompt(targetLanguage);

  let result: TranslatedFields;
  try {
    result = await callStructured({
      task: "translate",
      schema,
      system,
      user,
      userId: opts.userId,
      jobId: opts.jobId,
      provider: opts.provider,
    });
  } catch (err) {
    // Both gateway attempts still schema-invalid. Nothing has been
    // persisted; retrying the whole import is the escape hatch.
    if (err instanceof AppError && err.appCode === "VALIDATION") {
      throw schemaMismatch(input);
    }
    throw err;
  }

  const quantityIssue = firstQuantityMismatch(input, result);
  if (quantityIssue === null) return result;

  // The gateway's repair only covers schema violations; this check compares
  // against the INPUT, so it gets one repair call of its own.
  try {
    const repaired = await callStructured({
      task: "translate",
      schema,
      system,
      user: translateUserText(
        { ...recipeInput, targetLanguage },
        quantityIssue,
      ),
      userId: opts.userId,
      jobId: opts.jobId,
      provider: opts.provider,
    });
    if (firstQuantityMismatch(input, repaired) === null) return repaired;
  } catch (err) {
    if (err instanceof AppError && err.appCode === "VALIDATION") {
      throw schemaMismatch(input);
    }
    throw err;
  }
  throw new PermanentError(
    `the translator changed quantities or numbers (${quantityIssue}) — nothing was changed; retry the import`,
    { key: IMPORT_ERROR_KEYS.translateMismatch },
  );
}

/** The per-call line shapes: every line echoes its 1-based input index
 * (checked against its array position by the superRefine in indexedBatch)
 * and must be non-blank. */
export const translatedLineSchema = z.object({
  index: z.number().int().positive(),
  rawText: z.string().trim().min(1),
});
export const translatedStepSchema = z.object({
  index: z.number().int().positive(),
  text: z.string().trim().min(1),
});
export const translatedSectionSchema = z.object({
  index: z.number().int().positive(),
  text: z.string().trim().min(1).max(200),
});

/**
 * The per-call schema. Lengths and echoed indices are schema-level so the
 * gateway's repair retry engages on a merge, drop, or reorder; non-blank
 * strings and notes nullability are schema-level for the same reason.
 * (The notes contract is "matching nullability": a recipe without notes
 * must come back with null, one with notes with non-blank text.)
 */
function translateSchema(input: {
  notes: string | null;
  ingredients: string[];
  steps: string[];
  sections: string[];
}): z.ZodType<TranslatedFields> {
  const hasNotes = input.notes !== null && input.notes.trim() !== "";
  const schema = z.object({
    title: z.string().trim().min(1),
    notes: hasNotes ? z.string().trim().min(1) : z.null(),
    ingredients: indexedBatch(translatedLineSchema, input.ingredients.length),
    steps: indexedBatch(translatedStepSchema, input.steps.length),
    ...(input.sections.length > 0
      ? {
          sections: indexedBatch(
            translatedSectionSchema,
            input.sections.length,
          ),
        }
      : {}),
  });
  return schema as z.ZodType<TranslatedFields>;
}

/** An array of exactly `count` lines, each echoing its 1-based input
 * position — the superRefine turns a reorder into a schema violation. */
function indexedBatch<T extends z.ZodTypeAny>(line: T, count: number) {
  return z
    .array(line)
    .length(count)
    .superRefine((items, ctx) => {
      (items as Array<{ index: unknown }>).forEach((item, position) => {
        if (item.index !== position + 1) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `position ${position} echoes input index ${String(item.index)}; expected ${position + 1}`,
          });
        }
      });
    });
}

function schemaMismatch(input: {
  ingredients: string[];
  steps: string[];
  sections?: string[];
}): PermanentError {
  const sectionCount = input.sections?.length ?? 0;
  const sections =
    sectionCount === 0 ? "" : ` and ${sectionCount} section headings`;
  return new PermanentError(
    `the translator returned the wrong number of lines (expected ${input.ingredients.length} ingredients and ${input.steps.length} steps${sections}) — nothing was changed; retry the import`,
    { key: IMPORT_ERROR_KEYS.translateMismatch },
  );
}

/**
 * Distinct headings are ordered by first appearance in ingredient rows, then
 * first appearance in step rows. A shared heading is therefore sent once.
 */
function distinctSectionNames(
  ingredientSections: Array<string | null>,
  stepSections: Array<string | null>,
): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const section of [...ingredientSections, ...stepSections]) {
    const name = normaliseSection(section);
    if (name === null || seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  return names;
}

function translatedSection(
  section: string | null,
  translations: Map<string, string | null>,
): string | null {
  const source = normaliseSection(section);
  if (source === null) return null;
  const translated = translations.get(source);
  return translated === undefined ? source : translated;
}

/**
 * Writes the translated recipe row fields: title, notes, and the TARGET
 * language. Write discipline (T4 note): version + updated_at bump in the
 * same statement as every other recipe write. The version captured BEFORE
 * the model call is re-checked under lock: if the recipe was edited while
 * translation ran, the step fails (translateRace) instead of silently
 * clobbering the newer content.
 */
async function setTranslatedRecipe(
  tx: DbTx,
  recipeId: string,
  translated: Pick<TranslatedFields, "title" | "notes">,
  expectedVersion: number,
): Promise<void> {
  const [stored] = await tx
    .select({ version: recipes.version })
    .from(recipes)
    .where(eq(recipes.id, recipeId))
    .for("update")
    .limit(1);
  if (stored === undefined) {
    throw new PermanentError("the import's recipe no longer exists", {
      key: IMPORT_ERROR_KEYS.pageNoRecipe,
    });
  }
  if (stored.version !== expectedVersion) {
    throw new PermanentError(
      "the recipe was edited while it was being translated — nothing was changed; retry the import",
      { key: IMPORT_ERROR_KEYS.translateRace },
    );
  }
  await tx
    .update(recipes)
    .set({
      title: translated.title,
      notes: translated.notes,
      language: config.PRIMARY_LANGUAGE,
      version: stored.version + 1,
      updatedAt: new Date(),
    })
    .where(eq(recipes.id, recipeId));
}
