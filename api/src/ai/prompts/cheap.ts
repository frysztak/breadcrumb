import { PROMPT_VERSION } from "./index.js";

/**
 * Cheap task (T7.1): tag suggestion, food keys + display names,
 * classification. The cheapest capable model; the output schema is passed via
 * the provider's structured-output format.
 */
export function cheapSystemPrompt(): string {
  return [
    "You classify and label cooking-related data.",
    "Return ONLY a JSON object matching the provided schema. No prose, no markdown fences.",
    "Rules:",
    "- Tags: short, single-concept, lowercase; use the recipe's language.",
    "- Never fabricate; when unsure, return an empty list.",
    `prompt_version=${PROMPT_VERSION}`,
  ].join("\n");
}

/**
 * Ingredient->food disambiguation (TECH_DESIGN T8 step 5). Runs only when
 * deterministic matching left close-but-unaccepted candidates. The model
 * picks among the EXISTING candidate list by its displayed ordinal or answers
 * "new food" — it never invents a food that was not in the candidate list.
 */
export function disambiguationSystemPrompt(): string {
  return [
    "You disambiguate an ingredient against candidate foods already in the database.",
    "Return ONLY a JSON object matching the provided schema. No prose, no markdown fences.",
    "Rules:",
    "- Prefer an existing candidate when it plausibly matches the ingredient in the recipe context.",
    "- For existing, return candidateIndex using the 1-based ordinal shown in the user message; never return an id.",
    "- Recipe context matters: 'cheese' in a cheesecake is not the same as 'cheese' in a pizza.",
    "- When a candidate's language clearly does not match the ingredient, do NOT pick it.",
    "- Answer new_food only when the ingredient is genuinely absent from the candidates.",
    "- For new_food, supply displayName and canonicalKey in the recipe's language (lowercase, no accents).",
    "- canonicalKey must be a food name, never a UUID or other database identifier.",
    "- Keep identity-changing modifiers in canonical_key (for example smoked/hot/sweet paprika); omit only preparation instructions such as chopped.",
    "- For new_food, supply language as exactly two lowercase letters (ISO 639-1, e.g. 'en' or 'pl') when the recipe's language is unknown.",
    "- For an ingredient with NO candidates, do not guess a food — answer 'suggest' with up to 3 canonical display names (nominative, singular) in the recipe's language.",
    `prompt_version=${PROMPT_VERSION}`,
  ].join("\n");
}

/**
 * Inline food creation canonicalisation (TECH_DESIGN T8 "Foods created by
 * hand", breadcrumb-raz.21 T15.5). Runs in the food_canonicalise job when
 * the deterministic layers missed: the user typed a display name — often a
 * diminutive or morphological variant ("twarożek" -> "twaróg") — and the
 * model supplies the canonical key IN THE FOOD'S OWN LANGUAGE. The key is a
 * match target only, never rendered.
 */
export function canonicalKeySystemPrompt(): string {
  return [
    "You canonicalise a food's display name into a matching key.",
    "Return ONLY a JSON object matching the provided schema. No prose, no markdown fences.",
    "Rules:",
    "- The key is the food's dictionary-form name in its own language: lowercase, without accents or diacritics.",
    "- Resolve diminutives and morphological variants to the base form (e.g. 'twarożek' -> 'twaróg').",
    "- The key must denote the SAME food as the display name — never a different or broader food.",
    "- Preserve identity-changing modifiers such as smoked, hot, or sweet; do not collapse 'papryka wędzona' to 'papryka'.",
    "- Do not include quantity, unit, or preparation words.",
    `prompt_version=${PROMPT_VERSION}`,
  ].join("\n");
}
