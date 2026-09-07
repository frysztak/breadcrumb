import { PROMPT_VERSION } from "./index.js";

type StructureInput = "page" | "text" | "video";

/** Structure task (T7.1): raw JSON-LD or reader text -> RecipeDraft. */
export function structureSystemPrompt(input: StructureInput = "page"): string {
  const inputRules =
    input === "text"
      ? [
          "- The input is unstructured human text. It may contain chat headers, timestamps, sender names, quoted replies, emoji, signatures, URLs, ads, unrelated chatter before or after the recipe, no line breaks, or run-on prose with ingredients inline.",
          "- Ignore non-recipe surrounding text and keep chat noise, signatures, ads, URLs, and quoted replies out of every recipe field.",
          "- When several recipes are present, extract the first complete recipe only.",
          "- When the source has no line structure and ingredients appear as run-on prose, split that prose into one ingredient per ingredients[].rawText line while preserving the source wording. If the source has line structure, keep the ingredient lines verbatim and do not split, merge, reorder, or normalise them.",
          "- Instructions may be implicit prose paragraphs; preserve their meaning and source order without summarising or inventing steps.",
        ]
      : input === "video"
        ? [
            "- The input contains two labelled, potentially overlapping sources: an Instagram caption and a spoken-audio transcript, or a YouTube description and a spoken-audio transcript. Combine complementary details from both into one recipe and do not duplicate repeated ingredients or steps.",
            "- Social-video descriptions/captions may contain hashtags, handles, engagement prompts, music credits, ads, and unrelated story text. Audio transcripts may contain filler, transcription errors, and off-topic speech. Keep that social noise out of every recipe field.",
            "- Prefer an explicitly stated quantity, temperature, or time over a vague version, but do not invent or visually infer anything absent from both caption and transcript.",
            "- Preserve recipe instructions in their stated order. A social video may omit quantities or steps; leave those details absent for human review instead of completing the recipe from general cooking knowledge.",
          ]
        : [];
  const ingredientRule =
    input === "text"
      ? "- For line-oriented input, copy every ingredient line VERBATIM into ingredients[].rawText: no normalisation, unit conversion, splitting, merging, or reordering. The only exception is the no-line-structure run-on-prose rule below."
      : input === "video"
        ? "- Preserve each ingredient's wording from the more explicit source. Split a clearly stated caption list or spoken enumeration into one ingredients[].rawText entry per ingredient; do not normalise units or invent amounts."
        : "- Copy every ingredient line VERBATIM into ingredients[].rawText: no normalisation, unit conversion, splitting, merging, or reordering.";

  return [
    "You extract one recipe into the supplied JSON schema.",
    "Return ONLY a JSON object matching the provided schema. No prose or markdown fences.",
    "Rules:",
    "- Preserve the source language; do not translate.",
    "- Set language to the source language's ISO 639-1 code.",
    "- When structured recipe data and page text are both provided, use the page text to fill or correct incomplete structured fields. Do not invent details absent from both sources.",
    ingredientRule,
    ...inputRules,
    "- Copy each ingredient group heading into section on EVERY ingredient line under it; repeat the same heading for the whole contiguous run. Lines before any heading use null. Do not emit a heading as an ingredient line, invent headings, translate headings, or add a trailing colon.",
    "- Copy the servings/yield wording exactly when the source states it, including ranges and units; do not invent servings, and use null when absent.",
    "- Merge multi-paragraph instructions into steps in source order; do not renumber or summarise them.",
    "- Copy each instruction group heading into section on EVERY step under it; repeat the same heading for the whole contiguous run. Steps before any heading use null. Do not emit a heading as a step, invent headings, translate headings, or add a trailing colon.",
    "- When the source is not a recipe, return the closest schema-conforming empty fields rather than inventing a recipe.",
    `prompt_version=${PROMPT_VERSION}`,
  ].join("\n");
}
