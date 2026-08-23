import { PROMPT_VERSION } from "./index.js";

type StructureInput = "page" | "text";

/** Structure task (T7.1): raw JSON-LD or reader text -> RecipeDraft. */
export function structureSystemPrompt(input: StructureInput = "page"): string {
  const textCaptureRules =
    input === "text"
      ? [
          "- The input is unstructured human text. It may contain chat headers, timestamps, sender names, quoted replies, emoji, signatures, URLs, ads, unrelated chatter before or after the recipe, no line breaks, or run-on prose with ingredients inline.",
          "- Ignore non-recipe surrounding text and keep chat noise, signatures, ads, URLs, and quoted replies out of every recipe field.",
          "- When several recipes are present, extract the first complete recipe only.",
          "- When the source has no line structure and ingredients appear as run-on prose, split that prose into one ingredient per ingredients[].rawText line while preserving the source wording. If the source has line structure, keep the ingredient lines verbatim and do not split, merge, reorder, or normalise them.",
          "- Instructions may be implicit prose paragraphs; preserve their meaning and source order without summarising or inventing steps.",
        ]
      : [];
  const ingredientRule =
    input === "text"
      ? "- For line-oriented input, copy every ingredient line VERBATIM into ingredients[].rawText: no normalisation, unit conversion, splitting, merging, or reordering. The only exception is the no-line-structure run-on-prose rule below."
      : "- Copy every ingredient line VERBATIM into ingredients[].rawText: no normalisation, unit conversion, splitting, merging, or reordering.";

  return [
    "You extract one recipe into the supplied JSON schema.",
    "Return ONLY a JSON object matching the provided schema. No prose or markdown fences.",
    "Rules:",
    "- Preserve the source language; do not translate.",
    "- Set language to the source language's ISO 639-1 code.",
    "- When structured recipe data and page text are both provided, use the page text to fill or correct incomplete structured fields. Do not invent details absent from both sources.",
    ingredientRule,
    ...textCaptureRules,
    "- Copy each ingredient group heading into section on EVERY ingredient line under it; repeat the same heading for the whole contiguous run. Lines before any heading use null. Do not emit a heading as an ingredient line, invent headings, translate headings, or add a trailing colon.",
    "- Copy the servings/yield wording exactly when the source states it, including ranges and units; do not invent servings, and use null when absent.",
    "- Merge multi-paragraph instructions into steps in source order; do not renumber or summarise them.",
    "- Copy each instruction group heading into section on EVERY step under it; repeat the same heading for the whole contiguous run. Steps before any heading use null. Do not emit a heading as a step, invent headings, translate headings, or add a trailing colon.",
    "- When the source is not a recipe, return the closest schema-conforming empty fields rather than inventing a recipe.",
    `prompt_version=${PROMPT_VERSION}`,
  ].join("\n");
}
