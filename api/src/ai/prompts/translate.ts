import { PROMPT_VERSION } from "./index.js";

/**
 * Translate task (TECH_DESIGN T6 "translate", breadcrumb-2dn.5, DESIGN
 * §3/§7): the optional translate-at-import step. One structured call
 * translates title, notes, ingredient lines, steps, and (when present) the
 * distinct section headings into the instance primary language; the response
 * schema mirrors the input shape with array lengths validated against the
 * input, so a dropped/merged line is a schema violation the repair retry
 * engages on.
 */
export function translateSystemPrompt(targetLanguage: string): string {
  return [
    "You translate one recipe into the target language.",
    "Return ONLY a JSON object matching the provided schema. No prose, no markdown fences.",
    "Rules:",
    `- Translate every field into the language with ISO 639-1 code "${targetLanguage}".`,
    "- Translate culinary terms idiomatically, not literally: 'cottage cheese' becomes 'twaróg' in Polish, never a word-for-word calque.",
    "- Keep quantities and units in their ORIGINAL text form: never convert units, never restyle or recalculate numbers ('2 tbsp' must never become '30 ml').",
    "- Keep ingredient count and order identical; keep step count and order identical. Never merge, split, or reorder lines.",
    "- Output position i MUST correspond to input position i, and every line echoes its input position as index.",
    "- Section headings are short labels: translate each heading once, preserve heading count and order, and echo its input position as index. Do not add sentence punctuation or a trailing colon to a heading.",
    "- Translate the title, notes, every ingredient line, every step text, and every provided section heading.",
    "- notes must be null when the source has no notes.",
    `prompt_version=${PROMPT_VERSION}`,
  ].join("\n");
}

/**
 * The user message carrying the recipe to translate. Fields are numbered so
 * the index-alignment contract is explicit for the model (and for anyone
 * reading a call log). `repairHint` appends the validation feedback of a
 * repair call (mirroring the gateway's own repair phrasing).
 */
export function translateUserText(
  input: {
    title: string;
    notes: string | null;
    ingredients: string[];
    steps: string[];
    sections?: string[];
    targetLanguage: string;
  },
  repairHint?: string,
): string {
  const notes =
    input.notes === null || input.notes.trim() === ""
      ? "(no notes)"
      : input.notes;
  const numbered = (items: string[]): string =>
    items.map((item, index) => `${index + 1}. ${item}`).join("\n");
  const sections = input.sections ?? [];
  const sectionBatch =
    sections.length === 0
      ? []
      : [
          "",
          `Section headings (short labels): return exactly ${sections.length} headings, each echoing its input position as index.`,
          numbered(sections),
        ];
  const base = [
    `Target language (ISO 639-1): ${input.targetLanguage}`,
    `Return exactly ${input.ingredients.length} ingredient lines and exactly ${input.steps.length} steps, each echoing its input position as index.`,
    "",
    `Title: ${input.title}`,
    `Notes: ${notes}`,
    "",
    "Ingredient lines:",
    numbered(input.ingredients),
    "",
    "Steps:",
    numbered(input.steps),
    ...sectionBatch,
  ].join("\n");
  if (repairHint === undefined) return base;
  return `${base}\n\nYour previous response did not match the requirements.\n${repairHint}\nRespond with corrected JSON that conforms exactly to the schema.`;
}
