// Deterministic food-string normalisation (TECH_DESIGN T8 step 1): lowercase,
// accent-fold, strip punctuation and per-language prep words. Pure module —
// no DB, safe to call from worker/tests. The same normalisation is applied on
// insert (canonical keys) so exact matching works.
import { STRIP_WORDS_BY_LANGUAGE } from "./config/index.js";

/**
 * Lowercase + accent-fold + strip punctuation + remove per-language prep
 * words ("chopped", "posiekana", ...). Ł/ł is the one Latin letter without an
 * NFD decomposition, so it needs an explicit mapping.
 */
export function normalise(input: string, language?: string | null): string {
  let out = input
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // combining marks: ą->a, é->e, ...
    .replace(/[łŁ]/g, "l")
    .toLowerCase()
    // Non-letter/non-digit punctuation -> space, then collapse runs.
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

  const strip =
    language === undefined || language === null
      ? []
      : (STRIP_WORDS_BY_LANGUAGE[language] ?? []);
  if (strip.length > 0) {
    out = out
      .split(" ")
      .filter((w) => w !== "" && !strip.includes(w))
      .join(" ");
  }
  return out;
}
