import { PROMPT_VERSION } from "./index.js";

/**
 * Suggest tags task (TECH_DESIGN T6 "suggest tags", breadcrumb-2dn.21,
 * DESIGN §5): the LLM half of the cheapest point where tag sprawl is
 * attacked. The model sees the instance's existing tag list and is told to
 * REUSE before inventing; the deterministic half (jobs/tasks/suggest-tags.ts)
 * normalises every returned tag and reuses the existing row on a match, so
 * a prompt miss still cannot mint "Obiady" next to an existing "obiad".
 */
export function suggestTagsSystemPrompt(): string {
  return [
    "You suggest tags for one recipe using the supplied JSON schema.",
    "Return ONLY a JSON object matching the provided schema. No prose, no markdown fences.",
    "Rules:",
    "- Reuse a tag from the existing-tag list whenever one fits, with the EXACT spelling as listed.",
    "- Invent a new tag only when no existing tag describes the recipe.",
    "- Tags: short, single-concept, lowercase; write new tags in the recipe's language.",
    "- Never fabricate a tag the recipe does not support; when unsure, return fewer tags or an empty list.",
    `prompt_version=${PROMPT_VERSION}`,
  ].join("\n");
}
