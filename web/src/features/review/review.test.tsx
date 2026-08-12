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
    steps: [{ key: "step", text: "Cook" }],
    ingredients: [
      {
        key: "a",
        quantityMin: "",
        quantityMax: "",
        quantityRaw: null,
        unit: null,
        foodId: null,
        foodName: "",
        prepNote: "",
        rawText: "salt",
        matchState: "unmatched",
      },
      {
        key: "b",
        quantityMin: "1",
        quantityMax: "2",
        quantityRaw: null,
        unit: null,
        foodId: null,
        foodName: "",
        prepNote: "",
        rawText: "onion",
        matchState: "ambiguous",
      },
      {
        key: "c",
        quantityMin: "3",
        quantityMax: "",
        quantityRaw: null,
        unit: null,
        foodId: "food",
        foodName: "carrot",
        prepNote: "",
        rawText: "carrot",
        matchState: "matched",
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
      missingServings: false,
      missingSteps: false,
    });
  });

  it("flags only genuinely absent servings and steps", () => {
    expect(missingDataFor(draft({ servings: "", steps: [] }))).toMatchObject({
      missingServings: true,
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
        text: "Cook until tender.",
      },
    ],
    ingredientLines: [
      {
        id: "00000000-0000-0000-0000-000000000003",
        position: 0,
        quantityMin: "1",
        quantityMax: null,
        quantityRaw: "1 piece",
        unit: null,
        foodId: null,
        prepNote: null,
        rawText: "one onion",
        matchState: "unmatched",
        foodName: null,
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
