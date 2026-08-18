/**
 * imports.parse_ingredients (breadcrumb-2dn.6, T6 "parse ingredients", DESIGN
 * §4 crux): the LLM parses every ingredient line of one recipe in ONE call,
 * and a DETERMINISTIC layer validates the result against the closed units
 * table before anything is persisted. This is the crux layer — import,
 * nutrition, scaling, dedup and ingredient search all degrade together if
 * this is weak, so the model's output is treated as a proposal, never truth.
 *
 * Persisted per line (rawText is NEVER overwritten): quantity_min/max,
 * quantity_raw, unit, food_text, prep_note. A food string that does not
 * appear in the source is rejected: food_text stays NULL (match_foods
 * skips the line) but the validated quantity/unit survive — a validator
 * miss must not destroy a correct parse. Quantities that fail validation
 * are NULLed with the line's raw text in quantity_raw; an UNKNOWN unit
 * NULLs only the unit and also keeps the raw text in quantity_raw (the
 * numerics are still true — only the scale is unknown). Unquantified lines
 * ("sól do smaku") persist with NULL quantities — they are excluded from
 * nutrition later (DESIGN §4 open item), never dropped. Line count is
 * invariant: input lines === persisted rows.
 *
 * The parsed food string is persisted to ingredient_lines.food_text — the
 * structure step's schema has no food column, and match_foods (2dn.7) needs
 * matchFood()'s rawFoodString ("quantity/unit already removed by the parser").
 *
 * SECTION HEADINGS (2dn.23 audit decision): ingredient_lines.section is
 * deliberately NEVER selected or parsed. Headings are display metadata — they
 * must not leak into food_text, the LLM's parsing input (raw_text only), or
 * anything the deterministic validator sees. A recipe's parse output must be
 * identical with or without section headings.
 */

import { asc, eq } from "drizzle-orm";
import { z } from "zod";

import { parseIngredientsSystemPrompt } from "../../ai/prompts/parse-ingredients.js";
import type { AiProvider } from "../../ai/provider.js";
import { callStructured } from "../../ai/structured.js";
import { db } from "../../db/client.js";
import { ingredientLines, recipes } from "../../db/schema/index.js";
import { chain } from "../../domain/jobs/state.js";
import { resolveUnit } from "../../domain/units/index.js";
import { AppError } from "../../errors.js";
import { logger } from "../../logger.js";
import { defineTask } from "../index.js";
import { IMPORT_ERROR_KEYS, PermanentError, runImportStep } from "../retry.js";
import { importJobPayloadSchema, loadImportJob } from "./imports.js";

/** One line as the LLM must return it (issue contract). quantityMax is null
 * for a single value; both null = "to taste". unitRaw is as written in the
 * source and is resolved deterministically, never trusted by name. */
export const parsedLineSchema = z.object({
  quantityMin: z.number().nullable(),
  quantityMax: z.number().nullable(),
  unitRaw: z.string().nullable(),
  food: z.string(),
  prepNote: z.string().nullable(),
});
export type ParsedLine = z.infer<typeof parsedLineSchema>;

/** All lines of a recipe in one batch, aligned with the input indices.
 *
 * OBJECT root, never an array: the provider's structured-output mode
 * (json_schema + strict) rejects a root-level array (2dn.6 review #1). The
 * per-call schema in parseIngredientLines adds `.length(rawLines.length)` so
 * a count slip is a SCHEMA violation and the repair retry engages. */
export const parsedLinesSchema = z.object({
  lines: z.array(parsedLineSchema),
});

/** The deterministic layer's output for one line — what actually persists. */
export interface ValidatedLine {
  quantityMin: number | null;
  quantityMax: number | null;
  /** NULL = the structured values are authoritative; else the line's raw
   * text (the fallback the UI can render when numerics/unit are absent). */
  quantityRaw: string | null;
  /** A code from the CLOSED units table, or null (unknown unit / none). */
  unit: string | null;
  /** The parsed food string; null = food rejected (unmatched) — the
   * validated quantity/unit of the line are still kept. */
  foodText: string | null;
  prepNote: string | null;
}

/** Counters for the eval harness (2dn.17): per-import parse outcomes. */
export interface ParseCounters {
  /** Input lines received (=== persisted rows, always). */
  total: number;
  /** Lines whose food passed the source-substring check. */
  parsed: number;
  /** Lines with a unit resolved against the closed table. */
  withUnit: number;
  /** Lines that fell back to quantity_raw (bad quantities or unknown unit). */
  quantityRawFallback: number;
  /** Lines dropped to unmatched (hallucinated/empty food). */
  unmatched: number;
}

export const parseIngredientsTask = defineTask({
  name: "imports.parse_ingredients",
  schema: importJobPayloadSchema,
  run: async ({ payload, helpers }) => {
    await runImportStep({
      jobId: payload.importJobId,
      helpers,
      run: () => parseIngredients(payload.importJobId),
    });
  },
});

/** Exported for focused database-backed tests; production enters via the task. */
export async function parseIngredients(
  jobId: string,
  opts: { provider?: AiProvider } = {},
): Promise<void> {
  const job = await loadImportJob(jobId);
  if (job.recipeId === null) {
    // Same user-facing outcome as a page with no recognisable recipe: the
    // import cannot produce a draft, and retrying from the inbox re-runs it.
    throw new PermanentError("the import has no recipe to parse", {
      key: IMPORT_ERROR_KEYS.pageNoRecipe,
    });
  }
  const [recipe] = await db
    .select({ language: recipes.language })
    .from(recipes)
    .where(eq(recipes.id, job.recipeId))
    .limit(1);
  if (recipe === undefined) {
    throw new PermanentError("the import's recipe no longer exists", {
      key: IMPORT_ERROR_KEYS.pageNoRecipe,
    });
  }

  const lines = await db
    .select({ id: ingredientLines.id, rawText: ingredientLines.rawText })
    .from(ingredientLines)
    .where(eq(ingredientLines.recipeId, job.recipeId))
    .orderBy(asc(ingredientLines.position));

  if (lines.length === 0) {
    // structure always creates >= 1 line; this is the defensive path for
    // legacy jobs retried after a deploy. Nothing to parse — chain on.
    logger.debug(
      { jobId, recipeId: job.recipeId },
      "parse_ingredients skipped: recipe has no ingredient lines",
    );
    await db.transaction(async (tx) => {
      await chain(tx, job.id, "match_foods", { importJobId: job.id });
    });
    return;
  }

  const { lines: validated, counters } = await parseIngredientLines(
    lines.map((line) => line.rawText),
    recipe.language,
    {
      provider: opts.provider,
      userId: job.createdByUserId,
      jobId: job.id,
    },
  );

  await db.transaction(async (tx) => {
    for (const [index, line] of validated.entries()) {
      await tx
        .update(ingredientLines)
        .set({
          // numeric columns carry text (same convention as the units seed).
          quantityMin:
            line.quantityMin === null ? null : String(line.quantityMin),
          quantityMax:
            line.quantityMax === null ? null : String(line.quantityMax),
          quantityRaw: line.quantityRaw,
          unit: line.unit,
          foodText: line.foodText,
          prepNote: line.prepNote,
        })
        .where(eq(ingredientLines.id, lines[index]!.id));
    }
    await chain(tx, job.id, "match_foods", { importJobId: job.id });
  });

  logger.info(
    { jobId, recipeId: job.recipeId, ...counters },
    "parse_ingredients done",
  );
}

/** The model call + deterministic validation + counters, without DB access —
 * the seam the eval harness (2dn.17) drives directly. */
export async function parseIngredientLines(
  rawLines: string[],
  language: string | null,
  opts: { provider?: AiProvider; userId?: string; jobId?: string } = {},
): Promise<{ lines: ValidatedLine[]; counters: ParseCounters }> {
  // Alignment is contract #1: a batch whose count differs cannot be trusted
  // at any index (the model may have merged or split lines). The length is
  // part of the SCHEMA so a slip fails validation and the repair retry feeds
  // the error back to the model — a one-line merge is exactly what one
  // repair call fixes (2dn.6 review #4).
  const batchSchema = z.object({
    lines: z.array(parsedLineSchema).length(rawLines.length),
  });

  let parsed: ParsedLine[];
  try {
    const result = await callStructured({
      task: "extraction",
      schema: batchSchema,
      system: parseIngredientsSystemPrompt(),
      user: numberedInput(rawLines, language),
      userId: opts.userId,
      jobId: opts.jobId,
      provider: opts.provider,
    });
    parsed = result.lines;
  } catch (err) {
    // Both attempts still mismatched (or otherwise schema-invalid). Retrying
    // the whole import is the escape hatch — with a key so the inbox tells
    // the user that, instead of the generic "The import failed." (2dn.6
    // review #7).
    if (err instanceof AppError && err.appCode === "VALIDATION") {
      throw new PermanentError(
        `the ingredient parser returned the wrong number of lines (expected ${rawLines.length}) — nothing was parsed; retry the import`,
        {
          key: IMPORT_ERROR_KEYS.parseMismatch,
          params: { expected: rawLines.length },
        },
      );
    }
    throw err;
  }

  const lines = parsed.map((line, index) =>
    validateParsedLine(line, rawLines[index]!, language),
  );
  const counters: ParseCounters = {
    total: rawLines.length,
    parsed: lines.filter((line) => line.foodText !== null).length,
    withUnit: lines.filter((line) => line.unit !== null).length,
    quantityRawFallback: lines.filter((line) => line.quantityRaw !== null)
      .length,
    unmatched: lines.filter((line) => line.foodText === null).length,
  };
  return { lines, counters };
}

/** Indexed input so the batch contract ("position i === input line i") is
 * unambiguous for both the model and any human reading the call log. */
export function numberedInput(
  rawLines: string[],
  language: string | null,
): string {
  const header =
    language === null
      ? "Recipe language: unknown"
      : `Recipe language: ${language}`;
  const body = rawLines
    .map((line, index) => `${index + 1}. ${line}`)
    .join("\n");
  return `${header}\nParse every line; return exactly ${rawLines.length} objects.\n\n${body}`;
}

/** Accent-fold (NFD, strip combining marks), lowercase, and map ó -> o —
 * the comparison form for the loose food-substring check. ó is a base
 * letter (NFD does not decompose it) yet alternates with o in Polish
 * inflection ("miód" ~ "miodu"), so it is folded like any other accent. */
export function accentFold(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/ó/g, "o")
    .toLowerCase();
}

/**
 * The food string must appear in the source line, loosely: exact folded
 * substring first, then with 1 (min length 4), 2 (min 5) or 3 (min 6)
 * trailing characters dropped — the tolerance that lets the model normalise
 * Polish case and stem forms ("oliwa" from "2-3 łyżki oliwy", "cukier"
 * from "2 łyżki cukru"). The floors keep short foods ("sól") from
 * false-positiving on a common 1-2 letter prefix.
 */
export function foodAppearsInLine(food: string, rawText: string): boolean {
  const needle = accentFold(food).trim();
  const haystack = accentFold(rawText);
  if (needle === "") return false;
  if (haystack.includes(needle)) return true;
  if (needle.length >= 4 && haystack.includes(needle.slice(0, -1))) return true;
  if (needle.length >= 5 && haystack.includes(needle.slice(0, -2))) return true;
  if (needle.length >= 6 && haystack.includes(needle.slice(0, -3))) return true;
  return false;
}

/**
 * THE safety net (issue contract §3), pure and unit-testable. Per line:
 *
 *  - food not (loosely) present in the source -> food_text NULL (the line
 *    stays unmatched for match_foods), but the validated quantity/unit are
 *    still kept: a validator miss must not destroy a correct parse;
 *  - quantities must be finite positive numbers, and a range must satisfy
 *    min <= max; anything else -> NULL numerics and the line's raw text in
 *    quantity_raw;
 *  - a non-empty unitRaw is resolved through resolveUnit() against the
 *    CLOSED table; an unknown unit -> unit NULL and quantity_raw fallback,
 *    never an invented unit (the FK to units would reject it anyway);
 *  - unitRaw null/empty is "no unit" (to taste), NOT an unknown unit — it
 *    does not trigger the fallback;
 *  - languages outside the seeded pl/en sets fall back to the EN unit set:
 *    metric abbreviations ("g", "kg") are language-neutral, and a NULL or
 *    unseeded recipes.language must not discard every unit.
 */
export function validateParsedLine(
  parsed: ParsedLine,
  rawText: string,
  language: string | null,
): ValidatedLine {
  const quantity = validateQuantities(parsed.quantityMin, parsed.quantityMax);
  const unitRaw = parsed.unitRaw === null ? null : parsed.unitRaw.trim();
  // EN is the international metric reference set: unknown/null languages
  // fall back to it instead of resolving nothing (2dn.6 review #5).
  const unitLanguage = language === "pl" || language === "en" ? language : "en";
  const unit =
    unitRaw === null || unitRaw === ""
      ? null
      : resolveUnit(unitRaw, unitLanguage);
  const unitKnown = unitRaw === null || unitRaw === "" || unit !== null;

  const food = parsed.food.trim();
  return {
    quantityMin: quantity.min,
    quantityMax: quantity.max,
    // Fallback = the original line text; NULL means the structured values
    // are authoritative.
    quantityRaw: quantity.ok && unitKnown ? null : rawText,
    unit,
    foodText: food === "" || !foodAppearsInLine(food, rawText) ? null : food,
    prepNote: parsed.prepNote?.trim() || null,
  };
}

function validateQuantities(
  min: number | null,
  max: number | null,
): { ok: boolean; min: number | null; max: number | null } {
  const finitePositive = (value: number | null): value is number =>
    value !== null && Number.isFinite(value) && value > 0;
  if (min === null && max === null) {
    return { ok: true, min: null, max: null }; // "to taste"
  }
  if (min !== null && max === null) {
    return finitePositive(min)
      ? { ok: true, min, max: null }
      : { ok: false, min: null, max: null };
  }
  // Both present: a valid range needs min <= max (min === max is accepted —
  // the model may express a single value as a degenerate range).
  if (finitePositive(min) && finitePositive(max) && min <= max) {
    return { ok: true, min, max };
  }
  return { ok: false, min: null, max: null };
}
