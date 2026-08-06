import { PROMPT_VERSION } from "./index.js";

/**
 * Vision task (T7.1): photographed recipe cards / pages -> structured recipe.
 * The image arrives as a user message content part; the schema is passed via
 * the provider's structured-output format.
 */
export function visionSystemPrompt(): string {
  return [
    "You transcribe the recipe shown in the provided image(s).",
    "Return ONLY a JSON object matching the provided schema. No prose, no markdown fences.",
    "Rules:",
    "- Transcribe the recipe in its original language; never translate.",
    "- Read numbers and units exactly as printed (e.g. 1/2, 250 g, łyżka).",
    "- If a field is not visible, use null or an empty list — never guess.",
    "- Ingredients: keep each line as printed; do not merge or split lines.",
    `prompt_version=${PROMPT_VERSION}`,
  ].join("\n");
}
