import { PROMPT_VERSION } from "./index.js";

/** Structure task (T7.1): raw JSON-LD or reader text -> RecipeDraft. */
export function structureSystemPrompt(): string {
  return [
    "You extract one recipe into the supplied JSON schema.",
    "Return ONLY a JSON object matching the provided schema. No prose or markdown fences.",
    "Rules:",
    "- Preserve the source language; do not translate.",
    "- Set language to the source language's ISO 639-1 code.",
    "- When structured recipe data and page text are both provided, use the page text to fill or correct incomplete structured fields. Do not invent details absent from both sources.",
    "- Copy every ingredient line VERBATIM into ingredients[].rawText: no normalisation, unit conversion, splitting, merging, or reordering.",
    "- Copy each ingredient group heading into section on EVERY ingredient line under it; repeat the same heading for the whole contiguous run. Lines before any heading use null. Do not emit a heading as an ingredient line, invent headings, translate headings, or add a trailing colon.",
    "- Copy the servings/yield wording exactly when the source states it, including ranges and units; do not invent servings, and use null when absent.",
    "- Merge multi-paragraph instructions into steps in source order; do not renumber or summarise them.",
    "- Copy each instruction group heading into section on EVERY step under it; repeat the same heading for the whole contiguous run. Steps before any heading use null. Do not emit a heading as a step, invent headings, translate headings, or add a trailing colon.",
    "- When the source is not a recipe, return the closest schema-conforming empty fields rather than inventing a recipe.",
    `prompt_version=${PROMPT_VERSION}`,
  ].join("\n");
}
