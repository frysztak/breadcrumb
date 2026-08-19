import { z } from "zod";

import { normaliseSection } from "../recipes/schemas.js";

/**
 * The LLM's structure-step response. Deliberately keep this JSON Schema
 * permissive: recipe recognisability is checked separately after parsing so
 * the repair retry is reserved for actual schema violations.
 */
export const recipeDraftSchema = z.object({
  title: z.string(),
  /** Source-language ISO 639-1 code, detected by the extraction model. */
  language: z.string(),
  // Preserve source wording such as "8 - 10 kotletów". Numeric model
  // responses remain accepted for compatibility and are stringified at the
  // recipe persistence boundary.
  servings: z.union([z.string(), z.number()]).nullable(),
  notes: z.string().nullable(),
  ingredients: z.array(
    z.object({
      rawText: z.string(),
      // Required nullable field: OpenAI strict structured output requires
      // every property to appear in the JSON Schema's required list.
      // Long headings remain permissive here and are truncated by
      // sanitisation rather than triggering the repair retry.
      section: z.string().nullable(),
    }),
  ),
  steps: z.array(
    z.object({
      text: z.string(),
      // Same required-nullable + truncate-on-write contract as ingredient
      // sections.
      section: z.string().nullable(),
    }),
  ),
});
export type RecipeDraft = z.infer<typeof recipeDraftSchema>;

const languageNames = new Intl.DisplayNames(["en"], {
  type: "language",
  fallback: "none",
});

/**
 * Returns a canonical ISO 639-1 code or null. Intl's display-name data rejects
 * made-up two-letter strings (for example `zz`), while the canonical-locale
 * check rejects legacy aliases such as `iw` that expand to a different code.
 */
export function normaliseIso6391Language(value: string): string | null {
  const code = value.trim().toLowerCase();
  if (!/^[a-z]{2}$/.test(code)) return null;
  try {
    if (Intl.getCanonicalLocales(code)[0] !== code) return null;
    return languageNames.of(code) === undefined ? null : code;
  } catch {
    return null;
  }
}

/**
 * Applies the structure step's non-schema sanity checks. Ingredient raw text
 * and step text intentionally remain untouched: the extraction prompt requires
 * source wording/order to survive until their dedicated downstream steps.
 */
export function sanitiseRecipeDraft(draft: RecipeDraft): RecipeDraft | null {
  const title = draft.title.trim();
  const language = normaliseIso6391Language(draft.language);
  if (
    title === "" ||
    language === null ||
    draft.ingredients.length < 1 ||
    draft.steps.length < 1
  ) {
    return null;
  }
  return {
    ...draft,
    title,
    language,
    ingredients: draft.ingredients.map((ingredient) => ({
      ...ingredient,
      section: normaliseSection(ingredient.section),
    })),
    steps: draft.steps.map((step) => ({
      ...step,
      section: normaliseSection(step.section),
    })),
  };
}
