import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Meta, StoryObj } from "@storybook/react-vite";

import { RecipeDetail } from "./recipe-detail";
import { RecipeEditor, type RecipeRecord } from "./recipe-editor";

const units = [
  { code: "g", displayName: "gram" },
  { code: "tsp", displayName: "teaspoon" },
];

function recipe(overrides: Partial<RecipeRecord> = {}): RecipeRecord {
  return {
    id: "00000000-0000-0000-0000-000000000001",
    title: "Weeknight soup",
    language: "en",
    servings: "4",
    notes: "Serve with bread.",
    state: "reviewed",
    authorUserId: "00000000-0000-0000-0000-000000000002",
    authorDisplayName: "Ada",
    importedByUserId: null,
    importedByDisplayName: null,
    mainImageId: "00000000-0000-0000-0000-000000000003",
    archivedAt: null,
    version: 1,
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-01T00:00:00.000Z",
    tags: [{ id: "00000000-0000-0000-0000-000000000004", name: "quick" }],
    steps: [
      {
        id: "00000000-0000-0000-0000-000000000005",
        position: 0,
        section: null,
        text: "Simmer until tender.",
      },
      {
        id: "00000000-0000-0000-0000-000000000006",
        position: 1,
        section: null,
        text: "Taste and serve.",
      },
    ],
    ingredientLines: [
      {
        id: "00000000-0000-0000-0000-000000000007",
        position: 0,
        section: null,
        quantityMin: "200",
        quantityMax: null,
        quantityRaw: "200 g",
        unit: "g",
        foodId: "00000000-0000-0000-0000-000000000008",
        prepNote: "chopped",
        rawText: "200 g carrots, chopped",
        matchState: "matched",
        foodName: "carrot",
        foodText: "carrots",
        candidateFoods: [],
        candidateFoodNames: [],
      },
      {
        id: "00000000-0000-0000-0000-000000000009",
        position: 1,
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
    images: [
      {
        id: "00000000-0000-0000-0000-000000000003",
        blobId: "00000000-0000-0000-0000-000000000010",
        position: 0,
        url: "https://images.unsplash.com/photo-1547592180-85f173990554?auto=format&fit=crop&w=1200&q=80",
        thumbUrl: null,
      },
      {
        id: "00000000-0000-0000-0000-000000000011",
        blobId: "00000000-0000-0000-0000-000000000012",
        position: 1,
        url: "https://images.unsplash.com/photo-1476224203421-9ac39bcb3327?auto=format&fit=crop&w=1200&q=80",
        thumbUrl: null,
      },
    ],
    sources: [
      {
        id: "00000000-0000-0000-0000-000000000013",
        kind: "web",
        url: "https://example.com/weeknight-soup",
        blobId: null,
        readerText: "Original recipe text.",
        capturedAt: "2026-08-01T00:00:00.000Z",
      },
    ],
    ...overrides,
  };
}

function StoryProvider({ children }: { children: React.ReactNode }) {
  const client = React.useMemo(() => new QueryClient(), []);
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

const meta = {
  title: "Features/Recipe",
  component: RecipeDetail,
  args: {
    recipe: recipe(),
    units,
    canDelete: true,
    onEdit: () => {},
    onArchive: async () => {},
    onDelete: async () => {},
  },
} satisfies Meta<typeof RecipeDetail>;

export default meta;
type Story = StoryObj<typeof meta>;

export const ReviewedDetail: Story = {};

export const GroupedDetail: Story = {
  args: {
    recipe: groupedRecipe(),
  },
};

function groupedRecipe(): RecipeRecord {
  const base = recipe();
  return recipe({
    ingredientLines: [
      {
        ...base.ingredientLines[0]!,
        id: "ingredient-ungrouped",
        section: null,
      },
      {
        ...base.ingredientLines[0]!,
        id: "ingredient-sauce-1",
        section: "Sauce",
        rawText: "200 g carrots, chopped",
      },
      {
        ...base.ingredientLines[1]!,
        id: "ingredient-sauce-2",
        section: "Sauce",
        rawText: "mystery spice",
      },
      {
        ...base.ingredientLines[1]!,
        id: "ingredient-garnish",
        section: "Garnish",
        rawText: "fresh herbs",
      },
    ],
    steps: [
      { ...base.steps[0]!, id: "step-ungrouped", section: null },
      { ...base.steps[0]!, id: "step-sauce", section: "Sauce" },
      { ...base.steps[1]!, id: "step-garnish", section: "Garnish" },
    ],
  });
}

export const PhotoSource: Story = {
  args: {
    recipe: recipe({
      sources: [
        {
          id: "00000000-0000-0000-0000-000000000014",
          kind: "image",
          url: null,
          blobId: "00000000-0000-0000-0000-000000000010",
          readerText: null,
          capturedAt: "2026-08-01T00:00:00.000Z",
        },
      ],
    }),
  },
};

export const Editor: Story = {
  render: () => (
    <StoryProvider>
      <RecipeEditor
        initialRecipe={recipe()}
        initialLanguage="en"
        units={units}
        disableNavigationGuard
        onSave={async () => ({ recipe: recipe(), stale: false })}
        onSaved={() => {}}
      />
    </StoryProvider>
  ),
};
