import type { RecipeDocumentDraft } from "./document-editor";

/** The editable fields shared by a stored recipe and an import review. */
export interface RecipeDocumentSource {
  title: string;
  language: string | null;
  servings: string | null;
  notes: string | null;
  tags: Array<{ id: string; name: string }>;
  steps: Array<{
    id: string;
    position: number;
    text: string;
    /** Named section heading (2dn.23); null = ungrouped step. */
    section: string | null;
  }>;
  ingredientLines: Array<{
    id: string;
    position: number;
    /** Named section heading (2dn.23); null = ungrouped line. */
    section: string | null;
    quantityMin: string | null;
    quantityMax: string | null;
    quantityRaw: string | null;
    unit: string | null;
    foodId: string | null;
    prepNote: string | null;
    rawText: string;
    matchState: "matched" | "unmatched" | "ambiguous";
    foodName: string | null;
    foodText: string | null;
    candidateFoods: Array<{ id: string; displayName: string }>;
    candidateFoodNames: string[];
  }>;
}

export function normaliseSection(value: string | null): string | null {
  if (value === null) return null;
  const cleaned = value
    .trim()
    .replace(/\s+/g, " ")
    .replace(/(?:\s*:)+\s*$/, "")
    .trim();
  return cleaned === "" ? null : cleaned.slice(0, 200);
}

export interface ContiguousSectionRun<T> {
  section: string | null;
  items: T[];
  start: number;
  end: number;
}

/** Sections are metadata on rows; a group is a contiguous run, not a unique
 * heading name. Two separated runs may intentionally share a heading. */
export function contiguousSectionRuns<T extends { section: string | null }>(
  items: T[],
): Array<ContiguousSectionRun<T>> {
  const runs: Array<ContiguousSectionRun<T>> = [];
  for (const [index, item] of items.entries()) {
    const current = runs[runs.length - 1];
    if (current !== undefined && current.section === item.section) {
      current.items.push(item);
      current.end = index + 1;
    } else {
      runs.push({
        section: item.section,
        items: [item],
        start: index,
        end: index + 1,
      });
    }
  }
  return runs;
}

export function draftFromRecipe(
  recipe: RecipeDocumentSource,
): RecipeDocumentDraft {
  return {
    title: recipe.title,
    servings: recipe.servings ?? "",
    language: recipe.language ?? "en",
    notes: recipe.notes ?? "",
    tags: recipe.tags.map((tag) => tag.name),
    steps: recipe.steps.map((step) => ({
      key: step.id,
      text: step.text,
      section: normaliseSection(step.section),
    })),
    ingredients: recipe.ingredientLines.map((line) => ({
      key: line.id,
      section: normaliseSection(line.section),
      quantityMin: line.quantityMin ?? "",
      quantityMax: line.quantityMax ?? "",
      quantityRaw: line.quantityRaw,
      unit: line.unit,
      foodId: line.foodId,
      foodName: line.foodName ?? "",
      prepNote: line.prepNote ?? "",
      rawText: line.rawText,
      matchState: line.matchState,
      foodText: line.foodText,
      suggestions: line.candidateFoods,
      nameSuggestions: line.candidateFoodNames,
    })),
  };
}

export function patchFromDraft(
  draft: RecipeDocumentDraft,
  state: "draft" | "reviewed",
) {
  const emptyToNull = (value: string | null) =>
    value === null || value.trim() === "" ? null : value;
  const sectionToNull = (value: string | null) => normaliseSection(value);
  return {
    title: draft.title.trim(),
    language: emptyToNull(draft.language),
    servings: emptyToNull(draft.servings),
    notes: emptyToNull(draft.notes),
    state,
    tags: draft.tags,
    steps: draft.steps.map((step, position) => ({
      position,
      text: step.text.trim(),
      section: sectionToNull(step.section),
    })),
    ingredients: draft.ingredients.map((line, position) => ({
      position,
      section: sectionToNull(line.section),
      quantityMin: emptyToNull(line.quantityMin),
      quantityMax: emptyToNull(line.quantityMax),
      quantityRaw: line.quantityRaw,
      unit: line.unit,
      foodId: line.foodId,
      prepNote: emptyToNull(line.prepNote),
      rawText: line.rawText.trim(),
      matchState: line.matchState,
      candidateFoodIds:
        line.suggestions.length > 0
          ? line.suggestions.map((food) => food.id)
          : null,
      candidateFoodNames:
        line.nameSuggestions.length > 0 ? line.nameSuggestions : null,
    })),
  };
}
