// Deterministic food-string normalisation (TECH_DESIGN T8 step 1): lowercase,
// accent-fold, strip punctuation and per-language prep words. Pure module —
// no DB, safe to call from worker/tests. The same normalisation is applied on
// insert (canonical keys) so exact matching works.
import { STRIP_WORDS_BY_LANGUAGE } from "./config/index.js";

// Words that alter a food's identity rather than describing how to prepare
// it. Keep these conservative: a missed modifier is safer than blocking a
// legitimate morphological canonicalisation.
const DISTINGUISHING_MODIFIER_PREFIXES = [
  "wedzon",
  "ostr",
  "slod",
  "lagod",
  "pikant",
  "smoked",
  "spic",
  "sweet",
  "mild",
] as const;

/**
 * Lowercase + accent-fold + strip punctuation + remove per-language prep
 * words ("chopped", "posiekana", ...). Ł/ł is the one Latin letter without an
 * NFD decomposition, so it needs an explicit mapping.
 */
export function normalise(input: string, language?: string | null): string {
  return normaliseCanonicalKey(input, language);
}

/**
 * Fold a food key and remove only the configured preparation words. Matching
 * inputs and canonical keys share this fold, while identity-changing words
 * such as "wędzona", "ostra", and "słodka" remain in the key.
 */
export function normaliseCanonicalKey(
  input: string,
  language?: string | null,
): string {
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

/** UUID-looking values are database identifiers, not food names. The model
 * can return either hyphenated UUIDs or the space-folded form produced by
 * normaliseCanonicalKey(). */
export function isUuidLikeFoodKey(input: string): boolean {
  return /^[0-9a-f]{8}(?:[- ]?[0-9a-f]{4}){3}[- ]?[0-9a-f]{12}$/i.test(
    input.trim(),
  );
}

/**
 * Reject a canonical key that drops a known identity-changing modifier from
 * a multi-word display name. A one-word display name may legitimately change
 * through morphology ("twarożek" -> "twaróg"), and arbitrary multi-word
 * aliases may also canonicalise to one word ("biały ser" -> "twaróg"). This
 * keeps "papryka wędzona" from becoming the over-broad "papryka".
 */
export function preservesFoodModifiers(
  displayName: string,
  canonicalKey: string,
  language?: string | null,
): boolean {
  const displayWords = normaliseCanonicalKey(displayName)
    .split(" ")
    .filter(Boolean);
  if (displayWords.length <= 1) return true;

  const strip = new Set(
    language === undefined || language === null
      ? []
      : (STRIP_WORDS_BY_LANGUAGE[language] ?? []),
  );
  const keyWords = normaliseCanonicalKey(canonicalKey)
    .split(" ")
    .filter(Boolean);
  const modifiers = displayWords.filter(
    (word) =>
      !strip.has(word) &&
      DISTINGUISHING_MODIFIER_PREFIXES.some((prefix) =>
        word.startsWith(prefix),
      ),
  );
  return modifiers.every((modifier) =>
    keyWords.some((keyWord) => equivalentFoodWord(modifier, keyWord)),
  );
}

function equivalentFoodWord(a: string, b: string): boolean {
  if (a === b) return true;
  const common = commonPrefixLength(a, b);
  // Permit ordinary inflectional endings, but do not treat short unrelated
  // words as equivalent.
  return common >= 3 && common >= Math.min(a.length, b.length) - 1;
}

function commonPrefixLength(a: string, b: string): number {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
  return i;
}
