import { PROMPT_VERSION } from "./index.js";

/**
 * Vision task (breadcrumb-2dn.9, T6 "fetch (image)", T7.1): photographed
 * recipe cards / pages -> structured recipe. The images arrive as user
 * message content parts; the schema is passed via the provider's
 * structured-output format.
 *
 * NO OCR fallback ships: a bad transcription silently poisons the crux
 * layer, so the model is instructed to transcribe rather than "improve".
 */
export function visionSystemPrompt(): string {
  return [
    "You transcribe the recipe shown in the provided image(s) into the supplied JSON schema.",
    "Return ONLY a JSON object matching the provided schema. No prose, no markdown fences.",
    "Rules:",
    "- When several images are provided, they are pages of ONE recipe in reading order. Transcribe them as a single recipe in that order; never emit several recipes.",
    "- Transcribe what is written — do NOT complete, correct, or 'improve' a partial recipe. If a line is cut off, transcribe the visible part.",
    "- Keep every ingredient line VERBATIM in ingredients[].rawText: no normalisation, unit conversion, splitting, merging, or reordering.",
    "- Copy each printed ingredient group heading into section on EVERY ingredient line under it; repeat the same heading for the whole contiguous run. Lines before any heading use null. Do not emit a heading as an ingredient line, invent headings, translate headings, or add a trailing colon.",
    "- Copy every instruction into steps[].text in order; do not renumber or summarise them.",
    "- Copy each printed instruction group heading into section on EVERY step under it; repeat the same heading for the whole contiguous run. Steps before any heading use null. Do not emit a heading as a step, invent headings, translate headings, or add a trailing colon.",
    "- Read numbers and units exactly as printed (e.g. 1/2, 250 g, łyżka).",
    "- Detect the language of the recipe (including handwriting) and set language to its ISO 639-1 code.",
    "- Transcribe the servings/yield wording exactly as printed, including ranges and units; use null when absent and never invent servings.",
    "- If the image does not show a recipe, return the closest schema-conforming empty fields rather than inventing one.",
    "- Return photoRegions as an array of regions containing a photograph of the finished dish. Each region uses the one-based page number and normalised x, y, w, h coordinates (0 to 1) of the image; do not include text, handwriting, margins, or illustrations. Return an empty array when the pages are text or handwriting only.",
    `prompt_version=${PROMPT_VERSION}`,
  ].join("\n");
}

/**
 * The user text accompanying the image(s). For multi-page captures it
 * states the page count and order explicitly so the model has no reason to
 * treat the pages as independent recipes.
 */
export function visionUserText(pageCount: number): string {
  if (pageCount <= 1) {
    return "The image shows a photographed recipe card or page. Transcribe the full recipe.";
  }
  return `These images are pages of ONE recipe, in reading order: page 1 of ${pageCount} through page ${pageCount} of ${pageCount}. Transcribe the full recipe across all pages.`;
}
