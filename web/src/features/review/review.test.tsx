import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import i18n from "@/i18n";
import { api } from "@/trpc/client";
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

  it("counts ingredient rows, not their section metadata", () => {
    const sectioned = draft({
      ingredients: draft().ingredients.map((line, index) => ({
        ...line,
        section: index === 0 ? "Sauce" : "Garnish",
      })),
      steps: [{ key: "step", text: "Cook", section: "Method" }],
    });
    expect(missingDataFor(sectioned)).toMatchObject({
      quantityCount: 1,
      unmatchedCount: 2,
      missingSteps: false,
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
    mainImageId: null,
    images: [],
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

describe("review source provenance", () => {
  it("renders a stored video as playable provenance", async () => {
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ReviewEditor
          initialRecipe={recipe({
            sources: [
              {
                kind: "video",
                blobId: "00000000-0000-0000-0000-000000000099",
                readerText:
                  "Instagram caption:\n2 eggs\n\nSpoken audio transcript:\nWhisk.",
                structuredData: null,
                mappedData: null,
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

    await user.click(screen.getByRole("button", { name: "Peek at source" }));

    expect(
      await screen.findByLabelText("Original source video"),
    ).toHaveAttribute("src", "/api/blobs/00000000-0000-0000-0000-000000000099");
    expect(screen.queryByAltText("Source photo")).not.toBeInTheDocument();
  });

  it("falls back to the import job reader text when no source row exists", async () => {
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ReviewEditor
          initialRecipe={recipe({ sources: [] })}
          sourceReaderText="A pasted chat message with the original recipe."
          units={[]}
          disableNavigationGuard
          onDiscard={async () => {}}
          onSave={async () => ({ recipe: recipe(), stale: false })}
        />
      </QueryClientProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Peek at source" }));

    expect(
      await screen.findByText(
        "A pasted chat message with the original recipe.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("No source content is available for this import."),
    ).not.toBeInTheDocument();
  });
});

describe("reviewed save", () => {
  it("keeps the stale notice mounted before the completed-review navigation", async () => {
    const onReviewed = vi.fn();
    let submittedAction: "draft" | "reviewed" | null = null;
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
          onSave={async (draft, action) => {
            void draft;
            submittedAction = action;
            return {
              recipe: recipe({ state: "reviewed", version: 2 }),
              stale: true,
            };
          }}
        />
      </QueryClientProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Save as reviewed" }));

    await waitFor(() =>
      expect(onReviewed).toHaveBeenCalledWith(
        expect.objectContaining({ stale: true }),
      ),
    );
    expect(submittedAction).toBe("reviewed");
    expect(
      screen.getByText(/changed elsewhere while you were editing/i),
    ).toBeInTheDocument();
  });
});

describe("section headings", () => {
  it("renames every row in a run and removes only its heading", async () => {
    const user = userEvent.setup();
    const initialRecipe = recipe({
      ingredientLines: [
        {
          ...recipe().ingredientLines[0]!,
          id: "ingredient-a",
          section: "Sauce",
        },
        {
          ...recipe().ingredientLines[0]!,
          id: "ingredient-b",
          section: "Sauce",
          rawText: "two onions",
        },
      ],
      steps: [
        { ...recipe().steps[0]!, id: "step-a", section: "Method" },
        {
          ...recipe().steps[0]!,
          id: "step-b",
          section: "Method",
          text: "Serve.",
        },
      ],
    });
    let saved: ReviewDraft | null = null;
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ReviewEditor
          initialRecipe={initialRecipe}
          units={[]}
          disableNavigationGuard
          onDiscard={async () => {}}
          onSave={async (draft) => {
            saved = draft;
            return { recipe: initialRecipe, stale: false };
          }}
        />
      </QueryClientProvider>,
    );

    const headings = screen.getAllByRole("textbox", {
      name: "Section heading",
    });
    expect(headings).toHaveLength(2);
    expect(headings[0]).toHaveAttribute("maxLength", "200");
    await user.clear(headings[0]!);
    await user.type(headings[0]!, "Base");

    await user.click(screen.getByRole("button", { name: "Save as draft" }));
    await waitFor(() => expect(saved).not.toBeNull());
    expect(saved!.ingredients.map((line) => line.section)).toEqual([
      "Base",
      "Base",
    ]);

    await user.click(
      screen.getAllByRole("button", { name: "Remove section" })[0]!,
    );
    expect(
      screen.getAllByRole("textbox", { name: "Section heading" }),
    ).toHaveLength(1);
    expect(screen.getByText("one onion")).toBeInTheDocument();
    expect(screen.getByText("two onions")).toBeInTheDocument();
  });
});

describe("section row reordering", () => {
  it("inserts a forward drop before the destination and adopts its section", async () => {
    const base = recipe();
    const initialRecipe = recipe({
      ingredientLines: [
        {
          ...base.ingredientLines[0]!,
          id: "salt",
          rawText: "salt",
          section: null,
        },
        {
          ...base.ingredientLines[0]!,
          id: "pepper",
          rawText: "pepper",
          section: null,
        },
        {
          ...base.ingredientLines[0]!,
          id: "sauce",
          rawText: "sauce",
          section: "Sauce",
        },
        {
          ...base.ingredientLines[0]!,
          id: "garnish",
          rawText: "garnish",
          section: "Garnish",
        },
      ],
    });
    let saved: ReviewDraft | null = null;
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ReviewEditor
          initialRecipe={initialRecipe}
          units={[]}
          disableNavigationGuard
          onDiscard={async () => {}}
          onSave={async (draft) => {
            saved = draft;
            return { recipe: initialRecipe, stale: false };
          }}
        />
      </QueryClientProvider>,
    );

    const source = document.getElementById("review-ingredient-salt");
    const destination = document.getElementById("review-ingredient-sauce");
    expect(source).not.toBeNull();
    expect(destination).not.toBeNull();
    const sourceHandle = source!.querySelector("[data-drag-handle]");
    expect(sourceHandle).not.toBeNull();
    const rowOrder = ["salt", "pepper", "sauce", "garnish"];
    const rectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        const index = rowOrder.findIndex((key) =>
          this.id.endsWith(`ingredient-${key}`),
        );
        const top = Math.max(index, 0) * 80;
        return {
          bottom: top + 64,
          height: 64,
          left: 0,
          right: 600,
          top,
          width: 600,
          x: 0,
          y: top,
          toJSON: () => ({}),
        };
      });
    try {
      fireEvent.keyDown(sourceHandle!, { key: " ", code: "Space" });
      expect(sourceHandle).toHaveAttribute("aria-pressed", "true");
      await new Promise((resolve) => setTimeout(resolve, 0));
      fireEvent.keyDown(sourceHandle!, {
        key: "ArrowDown",
        code: "ArrowDown",
      });
      fireEvent.keyDown(sourceHandle!, {
        key: "ArrowDown",
        code: "ArrowDown",
      });
      fireEvent.keyDown(sourceHandle!, { key: " ", code: "Space" });
    } finally {
      rectSpy.mockRestore();
    }

    await user.click(screen.getByRole("button", { name: "Save as draft" }));
    await waitFor(() => expect(saved).not.toBeNull());
    expect(saved!.ingredients.map((line) => line.key)).toEqual([
      "pepper",
      "salt",
      "sauce",
      "garnish",
    ]);
    expect(saved!.ingredients.map((line) => line.section)).toEqual([
      null,
      "Sauce",
      "Sauce",
      "Garnish",
    ]);
  });

  it("moves a named section as a block", async () => {
    const base = recipe();
    const initialRecipe = recipe({
      ingredientLines: [
        {
          ...base.ingredientLines[0]!,
          id: "salt",
          rawText: "salt",
          section: null,
        },
        {
          ...base.ingredientLines[0]!,
          id: "sauce",
          rawText: "sauce",
          section: "Sauce",
        },
        {
          ...base.ingredientLines[0]!,
          id: "garnish",
          rawText: "garnish",
          section: "Garnish",
        },
      ],
    });
    let saved: ReviewDraft | null = null;
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ReviewEditor
          initialRecipe={initialRecipe}
          units={[]}
          disableNavigationGuard
          onDiscard={async () => {}}
          onSave={async (draft) => {
            saved = draft;
            return { recipe: initialRecipe, stale: false };
          }}
        />
      </QueryClientProvider>,
    );

    const garnishHandle = document.querySelector(
      '[data-section-id="section:garnish"] [data-drag-handle]',
    );
    expect(garnishHandle).not.toBeNull();
    const sectionOrder = ["sauce", "garnish"];
    const rectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        const sectionId = this.getAttribute("data-section-id");
        const index = sectionOrder.findIndex(
          (key) => sectionId === `section:${key}`,
        );
        const top = Math.max(index, 0) * 120;
        return {
          bottom: top + 100,
          height: 100,
          left: 0,
          right: 600,
          top,
          width: 600,
          x: 0,
          y: top,
          toJSON: () => ({}),
        };
      });
    try {
      fireEvent.keyDown(garnishHandle!, { key: " ", code: "Space" });
      expect(garnishHandle).toHaveAttribute("aria-pressed", "true");
      await new Promise((resolve) => setTimeout(resolve, 0));
      fireEvent.keyDown(garnishHandle!, {
        key: "ArrowUp",
        code: "ArrowUp",
      });
      fireEvent.keyDown(garnishHandle!, { key: " ", code: "Space" });
    } finally {
      rectSpy.mockRestore();
    }

    await user.click(screen.getByRole("button", { name: "Save as draft" }));
    await waitFor(() => expect(saved).not.toBeNull());
    expect(saved!.ingredients.map((line) => line.key)).toEqual([
      "salt",
      "garnish",
      "sauce",
    ]);
    expect(saved!.ingredients.map((line) => line.section)).toEqual([
      null,
      "Garnish",
      "Sauce",
    ]);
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

  function renderEditor(
    initialRecipe: ReviewRecipe,
    client: QueryClient = new QueryClient(),
  ) {
    render(
      <QueryClientProvider client={client}>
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

  it("closes the food picker when clicking another editor control", async () => {
    const user = userEvent.setup();
    renderEditor(recipe());

    const foodInput = screen.getByRole("combobox", { name: "Food" });
    await user.click(foodInput);
    expect(foodInput).toHaveAttribute("aria-expanded", "true");

    await user.click(screen.getByRole("textbox", { name: "Title" }));
    expect(foodInput).toHaveAttribute("aria-expanded", "false");
  });

  it("selects a server search result through the combobox", async () => {
    const user = userEvent.setup();
    const client = new QueryClient({
      defaultOptions: {
        queries: { retry: false, staleTime: Infinity },
      },
    });
    client.setQueryData(api.foods.search.queryKey({ q: "onion" }), {
      items: [
        {
          id: "onion",
          displayName: "onion",
          language: "en",
          dataState: "missing",
          usageCount: 3,
        },
      ],
    });
    renderEditor(
      recipe({
        ingredientLines: [
          {
            ...recipe().ingredientLines[0]!,
            foodName: "onion",
            foodText: "onion",
          },
        ],
      }),
      client,
    );

    const foodInput = screen.getByRole("combobox", { name: "Food" });
    await user.click(foodInput);
    const result = await screen.findByRole("option", {
      name: /onion.*used 3/i,
    });
    await user.click(result);

    expect(foodInput).toHaveValue("onion");
    expect(foodInput).toHaveAttribute("aria-expanded", "false");
  });

  it("renders up to 3 candidate chips and attaches on click via the picker path", async () => {
    const user = userEvent.setup();
    renderEditor(suggestionRecipe());

    expect(
      screen.getByRole("button", { name: "spring onion" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "red onion" }),
    ).toBeInTheDocument();
    expect(screen.getByText("No match yet:")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "spring onion" }));

    expect(
      screen.queryByRole("button", { name: "spring onion" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "red onion" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("No match yet:")).not.toBeInTheDocument();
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
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    try {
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
      expect(
        consoleError.mock.calls.some(([message]) =>
          String(message).includes("same key"),
        ),
      ).toBe(false);
    } finally {
      consoleError.mockRestore();
    }
  });
});
