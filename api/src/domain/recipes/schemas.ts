import { z } from "zod";

/**
 * Recipe write shapes (breadcrumb-raz.16, TECH_DESIGN T4/T5). These SAME
 * schemas are reused by the Phase 1 LLM extraction step (structure task) to
 * validate its structured output, so they are the single definition of a
 * recipe document — keep them here, not inline in the router.
 *
 * Types note: ingredient quantities are numeric columns, which drizzle maps
 * to strings (no precision loss). Servings are free-form text because sources
 * commonly provide ranges or units (for example, "8 - 10 kotletów"). Numeric
 * callers are still stringified for compatibility.
 */

const numericish = z.union([z.string(), z.number()]).transform(String);
const textish = z.union([z.string(), z.number()]).transform(String);

/**
 * Section-heading normalisation (2dn.23 model). Server-side contract, shared
 * by BOTH write paths (recipe CRUD here and jobs/tasks/persist-draft.ts, whose
 * draft shape is not validated against recipeInputSchema):
 * trim, collapse inner whitespace, remove terminal colons, "" -> null, cap
 * at 200 chars. Undefined/null -> null.
 *
 * The 200 cap differs by path on purpose: the CRUD schema REJECTS a longer
 * heading (client bug, typed by zod BEFORE this function runs), while the
 * draft path TRUNCATES — a long LLM heading is recoverable metadata and must
 * not fail the draft or burn a structure-step repair retry. Both paths
 * therefore never store > 200 chars, which the CHECK constraints backstop.
 */
function cleanSection(value: string): string | null {
  const cleaned = value
    .trim()
    .replace(/\s+/g, " ")
    .replace(/(?:\s*:)+\s*$/, "")
    .trim();
  return cleaned === "" ? null : cleaned;
}

export function normaliseSection(
  value: string | null | undefined,
): string | null {
  if (value === null || value === undefined) return null;
  return cleanSection(value)?.slice(0, 200) ?? null;
}

/** Optional named section heading (2dn.23), e.g. "Ingredients (sauce)".
 * null/undefined both persist as NULL (ungrouped line, no heading). The
 * transform normalises (trim, collapse inner whitespace, remove terminal
 * colons, "" -> null) BEFORE max(200), so a too-long raw value that
 * collapses under the limit is accepted; a still-too-long heading is
 * rejected. */
const sectionText = z
  .string()
  .transform(cleanSection)
  .pipe(z.string().max(200).nullable())
  .nullish();

export const ingredientLineInputSchema = z.object({
  position: z.number().int().min(0),
  // max NULL = single value; BOTH NULL = "to taste" — these MUST persist
  // (raz.16 rule: never reject unquantified lines).
  quantityMin: numericish.nullable().optional(),
  quantityMax: numericish.nullable().optional(),
  quantityRaw: z.string().nullable().optional(),
  unit: z.string().nullable().optional(),
  // NULL + match_state 'unmatched' MUST persist (food not yet matched).
  foodId: z.string().uuid().nullable().optional(),
  prepNote: z.string().nullable().optional(),
  rawText: z.string().min(1),
  matchState: z
    .enum(["matched", "unmatched", "ambiguous"])
    .default("unmatched"),
  // Display-only suggestion data from match_foods (2dn.22) — round-tripped
  // so a draft save keeps the review screen's chips on the next open.
  candidateFoodIds: z.array(z.string().uuid()).max(3).nullable().optional(),
  // LLM-generated name chips for zero-candidate lines (breadcrumb-81n).
  candidateFoodNames: z
    .array(z.string().trim().min(1).max(120))
    .max(3)
    .nullable()
    .optional(),
  // Section heading (2dn.23): NULL = ungrouped line.
  section: sectionText,
});
export type IngredientLineInput = z.infer<typeof ingredientLineInputSchema>;

export const stepInputSchema = z.object({
  position: z.number().int().min(0),
  text: z.string().min(1),
  // Section heading (2dn.23): NULL = ungrouped step.
  section: sectionText,
});
export type StepInput = z.infer<typeof stepInputSchema>;

export const recipeInputSchema = z.object({
  title: z.string().trim().min(1).max(500),
  language: z
    .string()
    .regex(
      /^[a-z]{2}$/,
      "language must be an ISO 639-1 code (two lowercase letters)",
    )
    .nullable()
    .optional(),
  servings: textish.nullable().optional(),
  notes: z.string().nullable().optional(),
  state: z.enum(["draft", "reviewed"]).default("draft"),
  /** Raw tag names — resolved to tag rows (normalised match, raz.16 rule). */
  tags: z.array(z.string().trim().min(1).max(100)).max(50),
  steps: z.array(stepInputSchema).max(200),
  ingredients: z.array(ingredientLineInputSchema).max(500),
});
export type RecipeInput = z.infer<typeof recipeInputSchema>;
