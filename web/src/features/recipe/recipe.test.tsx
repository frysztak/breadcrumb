import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import i18n from "@/i18n";
import { RecipeDetail } from "./recipe-detail";
import { draftFromRecipe, patchFromDraft } from "./recipe-document";
import {
  blankRecipeDraft,
  type RecipeRecord,
} from "./recipe-editor";

function recipe(overrides: Partial<RecipeRecord> = {}): RecipeRecord {
  return {
    id: "00000000-0000-0000-0000-000000000001",
    title: "Weeknight soup",
    language: "en",
    servings: "4",
    notes: "Serve hot.",
    state: "reviewed",
    authorUserId: "00000000-0000-0000-0000-000000000002",
    authorDisplayName: "Ada",
    importedByUserId: null,
    importedByDisplayName: null,
    mainImageId: null,
    archivedAt: null,
    version: 1,
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-01T00:00:00.000Z",
    tags: [{ id: "00000000-0000-0000-0000-000000000003", name: "quick" }],
    steps: [
      {
        id: "00000000-0000-0000-0000-000000000004",
        position: 0,
        text: "Simmer until tender.",
        section: null,
      },
    ],
    ingredientLines: [
      {
        id: "00000000-0000-0000-0000-000000000005",
        position: 0,
        section: null,
        quantityMin: null,
        quantityMax: null,
        quantityRaw: null,
        unit: null,
        foodId: null,
        prepNote: null,
        rawText: "mystery spice",
        matchState: "unmatched",
        foodName: null,
        foodText: "mystery spice",
        candidateFoods: [],
        candidateFoodNames: [],
      },
    ],
    images: [],
    sources: [
      {
        id: "00000000-0000-0000-0000-000000000006",
        kind: "web",
        url: "https://example.com/soup",
        blobId: null,
        readerText: null,
        capturedAt: "2026-08-01T00:00:00.000Z",
      },
    ],
    ...overrides,
  };
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
});

describe("recipe detail", () => {
  it("renders an unmatched ingredient as its raw text and keeps the source link", () => {
    render(
      <RecipeDetail
        recipe={recipe()}
        units={[]}
        canDelete={false}
        onEdit={() => {}}
        onArchive={async () => {}}
        onDelete={async () => {}}
      />,
    );

    expect(screen.getAllByText("mystery spice")).not.toHaveLength(0);
    expect(
      screen.getAllByRole("link", { name: "Open original page" })[0],
    ).toHaveAttribute("href", "https://example.com/soup");
  });
});

describe("recipe editor patch", () => {
  it("keeps unquantified unmatched lines valid for a regular recipe save", () => {
    const draft = blankRecipeDraft("en");
    const patch = patchFromDraft(
      {
        ...draft,
        title: "Soup",
        servings: "4",
        ingredients: [
          {
            key: "line",
            section: null,
            quantityMin: "",
            quantityMax: "",
            quantityRaw: null,
            unit: null,
            foodId: null,
            foodName: "",
            prepNote: "",
            rawText: "mystery spice",
            matchState: "unmatched",
            foodText: "mystery spice",
            suggestions: [],
            nameSuggestions: [],
          },
        ],
      },
      "reviewed",
    );

    expect(patch).toMatchObject({
      state: "reviewed",
      ingredients: [
        {
          quantityMin: null,
          quantityMax: null,
          foodId: null,
          rawText: "mystery spice",
          matchState: "unmatched",
        },
      ],
    });
  });

  it("round-trips section headings so an editor save never wipes them (2dn.23)", () => {
    // Regression: patchFromDraft once rebuilt steps/ingredients without
    // section, and updateRecipeDocument deletes + reinserts every child row
    // — the first save from the editor or review screen silently dropped
    // every heading.
    const draft = draftFromRecipe({
      title: "Sectioned",
      language: "en",
      servings: null,
      notes: null,
      tags: [],
      steps: [
        {
          id: "s1",
          position: 1,
          text: "Make the base",
          section: "Preparation (base)",
        },
        { id: "s2", position: 2, text: "Standalone", section: null },
      ],
      ingredientLines: [
        {
          id: "l1",
          position: 1,
          section: "Ingredients (base)",
          quantityMin: null,
          quantityMax: null,
          quantityRaw: null,
          unit: null,
          foodId: null,
          prepNote: null,
          rawText: "200 g flour",
          matchState: "unmatched",
          foodName: null,
          foodText: null,
          candidateFoods: [],
          candidateFoodNames: [],
        },
        {
          id: "l2",
          position: 2,
          section: null,
          quantityMin: null,
          quantityMax: null,
          quantityRaw: null,
          unit: null,
          foodId: null,
          prepNote: null,
          rawText: "salt",
          matchState: "unmatched",
          foodName: null,
          foodText: null,
          candidateFoods: [],
          candidateFoodNames: [],
        },
      ],
    });

    expect(draft.steps.map((s) => s.section)).toEqual([
      "Preparation (base)",
      null,
    ]);
    expect(draft.ingredients.map((l) => l.section)).toEqual([
      "Ingredients (base)",
      null,
    ]);

    const patch = patchFromDraft(draft, "draft");
    expect(patch.steps.map((s) => s.section)).toEqual([
      "Preparation (base)",
      null,
    ]);
    expect(patch.ingredients.map((l) => l.section)).toEqual([
      "Ingredients (base)",
      null,
    ]);

    // Whitespace-only headings normalise to null, matching the server.
    const patch2 = patchFromDraft(
      {
        ...draft,
        steps: [{ key: "s1", text: "Step", section: "   " }],
      },
      "draft",
    );
    expect(patch2.steps[0]!.section).toBeNull();
  });
});
