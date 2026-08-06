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
 * picks among the EXISTING candidate list or answers "new food" — it never
 * invents a food that was not in the candidate list.
 */
export function disambiguationSystemPrompt(): string {
  return [
    "You disambiguate an ingredient against candidate foods already in the database.",
    "Return ONLY a JSON object matching the provided schema. No prose, no markdown fences.",
    "Rules:",
    "- Prefer an existing candidate when it plausibly matches the ingredient in the recipe context.",
    "- Recipe context matters: 'cheese' in a cheesecake is not the same as 'cheese' in a pizza.",
    "- When a candidate's language clearly does not match the ingredient, do NOT pick it.",
    "- Answer new_food only when the ingredient is genuinely absent from the candidates.",
    "- For new_food, supply display_name and canonical_key in the recipe's language (lowercase, no accents).",
    "- For new_food, supply language as exactly two lowercase letters (ISO 639-1, e.g. 'en' or 'pl') when the recipe's language is unknown.",
    `prompt_version=${PROMPT_VERSION}`,
  ].join("\n");
}
