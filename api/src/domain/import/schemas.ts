import { z } from "zod";

/**
 * The LLM's structure-step response. Deliberately keep this JSON Schema
 * permissive: recipe recognisability is checked separately after parsing so
 * the repair retry is reserved for actual schema violations.
 */
export const recipeDraftSchema = z.object({
  title: z.string(),
  /** Source-language ISO 639-1 code, detected by the extraction model. */
  language: z.string(),
  servings: z.number().nullable(),
  notes: z.string().nullable(),
  ingredients: z.array(
    z.object({
      rawText: z.string(),
      // Optional named section heading (2dn.23). Permissive here on purpose:
      // the EXTRACTION task (2dn.24) makes the model emit it and owns its
      // validation contract; absent/null = ungrouped line. persist-draft
      // normalises on write (domain/recipes/schemas.normaliseSection), which
      // TRUNCATES at 200 chars rather than reject: a long heading is
      // recoverable metadata and must not fail the draft or trigger the
      // structure step's repair retry.
      section: z.string().nullable().optional(),
    }),
  ),
  steps: z.array(
    z.object({
      text: z.string(),
      // Same permissive + truncate-on-write contract as ingredient sections.
      section: z.string().nullable().optional(),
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
  return { ...draft, title, language };
}
