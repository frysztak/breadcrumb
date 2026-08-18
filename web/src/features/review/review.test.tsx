import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import i18n from "@/i18n";
import {
  missingDataFor,
  ReviewEditor,
  type ReviewDraft,
  type ReviewRecipe,
} from "./index";

function draft(overrides: Partial<ReviewDraft> = {}): ReviewDraft {
  return {
    recipeId: "recipe",
    version: 1,
    title: "Recipe",
    servings: "4",
    language: "en",
    notes: "",
    tags: [],
    steps: [{ key: "step", text: "Cook", section: null }],
    ingredients: [
      {
        key: "a",
        section: null,
        quantityMin: "",
        quantityMax: "",
        quantityRaw: null,
        unit: null,
        foodId: null,
        foodName: "",
        prepNote: "",
        rawText: "salt",
        matchState: "unmatched",
        foodText: "salt",
        suggestions: [],
        nameSuggestions: [],
      },
      {
        key: "b",
        section: null,
        quantityMin: "1",
        quantityMax: "2",
        quantityRaw: null,
        unit: null,
        foodId: null,
        foodName: "",
        prepNote: "",
        rawText: "onion",
        matchState: "ambiguous",
        foodText: "onion",
        suggestions: [],
        nameSuggestions: [],
      },
      {
        key: "c",
        section: null,
        quantityMin: "3",
        quantityMax: "",
        quantityRaw: null,
        unit: null,
        foodId: "food",
        foodName: "carrot",
        prepNote: "",
        rawText: "carrot",
        matchState: "matched",
        foodText: "carrot",
        suggestions: [],
        nameSuggestions: [],
      },
    ],
    ...overrides,
  };
}

describe("missingDataFor", () => {
  it("counts quantity fields and match_state independently", () => {
    expect(missingDataFor(draft())).toMatchObject({
      quantityCount: 1,
      unmatchedCount: 2,
      firstQuantityKey: "a",
      firstUnmatchedKey: "a",
      missingSteps: false,
    });
  });

  it("flags genuinely absent steps", () => {
    expect(missingDataFor(draft({ servings: "", steps: [] }))).toMatchObject({
      missingSteps: true,
    });
  });
});

function recipe(overrides: Partial<ReviewRecipe> = {}): ReviewRecipe {
  return {
    id: "00000000-0000-0000-0000-000000000001",
    title: "Weeknight soup",
    language: "en",
    servings: "4",
    notes: "",
    state: "draft",
    version: 1,
    tags: [],
    steps: [
      {
        id: "00000000-0000-0000-0000-000000000002",
        position: 0,
        section: null,
        text: "Cook until tender.",
      },
    ],
    ingredientLines: [
      {
        id: "00000000-0000-0000-0000-000000000003",
        position: 0,
        section: null,
        quantityMin: "1",
        quantityMax: null,
        quantityRaw: "1 piece",
        unit: null,
        foodId: null,
        prepNote: null,
        rawText: "one onion",
        matchState: "unmatched",
        foodName: null,
        foodText: "onion",
        candidateFoods: [],
        candidateFoodNames: [],
      },
    ],
    sources: [],
    ...overrides,
  };
}

afterEach(() => vi.unstubAllGlobals());

beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.stubGlobal(
    "matchMedia",
    vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }),
  );
});

describe("reviewed save", () => {
  it("keeps the stale notice mounted before the completed-review navigation", async () => {
    const onReviewed = vi.fn();
    const client = new QueryClient();
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={client}>
        <ReviewEditor
          initialRecipe={recipe()}
          units={[]}
          disableNavigationGuard
          onDiscard={async () => {}}
          onReviewed={onReviewed}
          onSave={async () => ({
            recipe: recipe({ state: "reviewed", version: 2 }),
            stale: true,
          })}
        />
      </QueryClientProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Save as reviewed" }));

    await waitFor(() =>
      expect(onReviewed).toHaveBeenCalledWith(
        expect.objectContaining({ stale: true }),
      ),
    );
    expect(
      screen.getByText(/changed elsewhere while you were editing/i),
    ).toBeInTheDocument();
  });
});

describe("candidate suggestions (2dn.22)", () => {
  function suggestionRecipe() {
    return recipe({
      ingredientLines: [
        {
          id: "00000000-0000-0000-0000-000000000003",
          position: 0,
          section: null,
          quantityMin: "1",
          quantityMax: null,
          quantityRaw: "1 piece",
          unit: null,
          foodId: null,
          prepNote: null,
          rawText: "one onion",
          matchState: "unmatched",
          foodName: null,
          foodText: "onion",
          candidateFoods: [
            { id: "spring-onion", displayName: "spring onion" },
            { id: "red-onion", displayName: "red onion" },
          ],
          candidateFoodNames: [],
        },
      ],
    });
  }

  function renderEditor(initialRecipe: ReviewRecipe) {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ReviewEditor
          initialRecipe={initialRecipe}
          units={[]}
          disableNavigationGuard
          onDiscard={async () => {}}
          onSave={async () => ({ recipe: initialRecipe, stale: false })}
        />
      </QueryClientProvider>,
    );
  }

  it("renders up to 3 candidate chips and attaches on click via the picker path", async () => {
    const user = userEvent.setup();
    renderEditor(suggestionRecipe());

    expect(
      screen.getByRole("button", { name: "spring onion" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "red onion" }),
    ).toBeInTheDocument();
    expect(screen.getByText("1 to match")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "spring onion" }));

    expect(
      screen.queryByRole("button", { name: "spring onion" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "red onion" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("1 to match")).not.toBeInTheDocument();
    // The same write path as a picker select: the row is now matched and the
    // picker shows the attached food's display name.
    expect(screen.getByDisplayValue("spring onion")).toBeInTheDocument();
  });

  it("offers one create-new-food suggestion pre-filled with the parsed food text", () => {
    renderEditor(suggestionRecipeWithCandidateFoods([]));

    expect(
      screen.getByRole("button", { name: "Create food “onion”" }),
    ).toBeInTheDocument();
    // No chips when there are no near candidates.
    expect(
      screen.queryByRole("button", { name: "spring onion" }),
    ).not.toBeInTheDocument();
  });

  function suggestionRecipeWithCandidateFoods(
    candidateFoods: Array<{ id: string; displayName: string }>,
  ) {
    return recipe({
      ingredientLines: [
        {
          id: "00000000-0000-0000-0000-000000000003",
          position: 0,
          section: null,
          quantityMin: "1",
          quantityMax: null,
          quantityRaw: "1 piece",
          unit: null,
          foodId: null,
          prepNote: null,
          rawText: "one onion",
          matchState: "unmatched",
          foodName: null,
          foodText: "onion",
          candidateFoods,
          candidateFoodNames: [],
        },
      ],
    });
  }

  it("renders LLM name chips for zero-candidate lines instead of the fallback (81n)", () => {
    renderEditor(
      recipe({
        ingredientLines: [
          {
            id: "00000000-0000-0000-0000-000000000003",
            position: 0,
            section: null,
            quantityMin: "1",
            quantityMax: null,
            quantityRaw: "1 piece",
            unit: null,
            foodId: null,
            prepNote: null,
            rawText: "kurkumy",
            matchState: "unmatched",
            foodName: null,
            foodText: "kurkumy",
            candidateFoods: [],
            candidateFoodNames: ["kurkuma", "kurkuma mielona"],
          },
        ],
      }),
    );

    expect(screen.getByRole("button", { name: "kurkuma" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "kurkuma mielona" }),
    ).toBeInTheDocument();
    // The foodText fallback button yields to the generated names.
    expect(
      screen.queryByRole("button", { name: "Create food “kurkumy”" }),
    ).not.toBeInTheDocument();
  });

  it("renders nothing for a parser-rejected line (no food text, no candidates)", () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ReviewEditor
          initialRecipe={recipe({
            ingredientLines: [
              {
                id: "00000000-0000-0000-0000-000000000003",
                position: 0,
                section: null,
                quantityMin: null,
                quantityMax: null,
                quantityRaw: null,
                unit: null,
                foodId: null,
                prepNote: null,
                rawText: "(unparsed line)",
                matchState: "unmatched",
                foodName: null,
                foodText: null,
                candidateFoods: [],
                candidateFoodNames: [],
              },
            ],
          })}
          units={[]}
          disableNavigationGuard
          onDiscard={async () => {}}
          onSave={async () => ({ recipe: recipe(), stale: false })}
        />
      </QueryClientProvider>,
    );
    expect(screen.queryByText("Suggestions")).not.toBeInTheDocument();
  });
});
