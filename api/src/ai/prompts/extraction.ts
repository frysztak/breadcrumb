import { PROMPT_VERSION } from "./index.js";

/**
 * Extraction task (T7.1): web page text -> structured recipe. The output
 * schema is passed separately via the provider's structured-output format.
 */
export function extractionSystemPrompt(): string {
  return [
    "You extract structured recipe data from raw web page text.",
    "Return ONLY a JSON object matching the provided schema. No prose, no markdown fences.",
    "Rules:",
    "- Keep the recipe in its original language; never translate.",
    "- Preserve original spelling and diacritics.",
    "- When a field is not present in the source, use null or an empty list — never invent values.",
    "- Ingredients: keep each line as the source wrote it; do not merge or split lines.",
    `prompt_version=${PROMPT_VERSION}`,
  ].join("\n");
}
