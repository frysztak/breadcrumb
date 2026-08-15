import { PROMPT_VERSION } from "./index.js";

/**
 * Parse ingredients task (TECH_DESIGN T6 "parse ingredients", breadcrumb-2dn.6):
 * the LLM half of the crux layer. The model produces structured lines for ALL
 * languages in one call; a deterministic validation layer (jobs/tasks/
 * parse-ingredients.ts) is the safety net over everything this prompt can get
 * wrong — this prompt is the input to that net, never the source of truth.
 */
export function parseIngredientsSystemPrompt(): string {
  return [
    "You parse one recipe's ingredient list into the supplied JSON schema.",
    "Return ONLY a JSON array of objects matching the provided schema. No prose or markdown fences.",
    "The user message numbers every input line. Output position i MUST correspond to input line i: exactly one object per line, same count, same order. Never merge, split, or reorder lines.",
    "For each line produce:",
    "- quantityMin / quantityMax: numeric amounts as written.",
    '  * Single value ("2", "1½ cup") -> min 2 / min 1.5, max null.',
    '  * Ranges ("2-3 łyżki") -> min 2, max 3.',
    '  * Fractions and unicode fractions ("1½", "1 1/2", "1/2") become decimals (1.5, 0.5).',
    '  * No quantity, "a pinch", "do smaku", "to taste" -> BOTH null.',
    "  * NEVER invent a quantity that is not in the line.",
    '- unitRaw: the unit exactly as written in the line ("łyżki", "cups", "g"); null when the line has no unit or an idiomatic no-quantity phrase.',
    '- food: ONLY the food string, in the recipe\'s language, without quantity, unit, or prep note ("oliwa", "flour"). The food must appear in the line. Do not translate.',
    '- prepNote: the preparation/descriptive note after the food ("finely chopped", "drobno posiekana"); null when absent.',
    `prompt_version=${PROMPT_VERSION}`,
  ].join("\n");
}
