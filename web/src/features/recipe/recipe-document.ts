import type { RecipeDocumentDraft } from "./document-editor";

/** The editable fields shared by a stored recipe and an import review. */
export interface RecipeDocumentSource {
  title: string;
  language: string | null;
  servings: string | null;
  notes: string | null;
  tags: Array<{ id: string; name: string }>;
  steps: Array<{ id: string; position: number; text: string }>;
  ingredientLines: Array<{
    id: string;
    position: number;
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

export function draftFromRecipe(
  recipe: RecipeDocumentSource,
): RecipeDocumentDraft {
  return {
    title: recipe.title,
    servings: recipe.servings ?? "",
    language: recipe.language ?? "en",
    notes: recipe.notes ?? "",
    tags: recipe.tags.map((tag) => tag.name),
    steps: recipe.steps.map((step) => ({ key: step.id, text: step.text })),
    ingredients: recipe.ingredientLines.map((line) => ({
      key: line.id,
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
  const emptyToNull = (value: string) => (value.trim() === "" ? null : value);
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
    })),
    ingredients: draft.ingredients.map((line, position) => ({
      position,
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
