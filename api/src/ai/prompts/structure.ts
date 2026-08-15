import { PROMPT_VERSION } from "./index.js";

/** Structure task (T7.1): raw JSON-LD or reader text -> RecipeDraft. */
export function structureSystemPrompt(): string {
  return [
    "You extract one recipe into the supplied JSON schema.",
    "Return ONLY a JSON object matching the provided schema. No prose or markdown fences.",
    "Rules:",
    "- Preserve the source language; do not translate.",
    "- Set language to the source language's ISO 639-1 code.",
    "- Copy every ingredient line VERBATIM into ingredients[].rawText: no normalisation, unit conversion, splitting, merging, or reordering.",
    "- Do not invent servings; use null when the source does not state them.",
    "- Merge multi-paragraph instructions into steps in source order; do not renumber or summarise them.",
    "- When the source is not a recipe, return the closest schema-conforming empty fields rather than inventing a recipe.",
    `prompt_version=${PROMPT_VERSION}`,
  ].join("\n");
}
