import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useTranslation } from "react-i18next";

import { ReviewEditor, type ReviewRecipe, UnsavedChangesDialog } from "./index";

const units = [
  { code: "g", displayName: "gram" },
  { code: "tsp", displayName: "teaspoon" },
  { code: "piece", displayName: "piece" },
];

function recipe(overrides: Partial<ReviewRecipe> = {}): ReviewRecipe {
  return {
    id: "00000000-0000-0000-0000-000000000001",
    title: "Weeknight soup",
    language: "en",
    servings: "4",
    notes: "",
    state: "draft",
    version: 1,
    tags: [{ id: "00000000-0000-0000-0000-000000000002", name: "quick" }],
    steps: [
      {
        id: "00000000-0000-0000-0000-000000000003",
        position: 0,
        section: null,
        text: "Cook until tender.",
      },
    ],
    ingredientLines: [
      {
        id: "00000000-0000-0000-0000-000000000004",
        position: 0,
        section: null,
        quantityMin: "200",
        quantityMax: null,
        quantityRaw: "200 g",
        unit: "g",
        foodId: "00000000-0000-0000-0000-000000000005",
        foodName: "carrot",
        prepNote: "chopped",
        rawText: "200 g carrots, chopped",
        matchState: "matched",
        foodText: "carrots",
        candidateFoods: [],
        candidateFoodNames: [],
      },
    ],
    mainImageId: null,
    images: [],
    sources: [
      {
        kind: "web",
        blobId: null,
        readerText:
          "Weeknight soup\n\nIngredients and method from the original page.",
        structuredData: null,
        mappedData: null,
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
  title: "Features/Review",
  component: ReviewEditor,
  decorators: [
    (Story) => (
      <StoryProvider>
        <Story />
      </StoryProvider>
    ),
  ],
  args: {
    initialRecipe: recipe(),
    units,
    disableNavigationGuard: true,
    onSave: async () => ({ recipe: recipe(), stale: false }),
    onDiscard: async () => {},
  },
} satisfies Meta<typeof ReviewEditor>;

export default meta;
type Story = StoryObj<typeof meta>;

export const PerfectExtraction: Story = {};

export const GroupedExtraction: Story = {
  args: {
    initialRecipe: groupedRecipe(),
  },
};

function groupedRecipe(): ReviewRecipe {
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
      },
      {
        ...base.ingredientLines[0]!,
        id: "ingredient-sauce-2",
        section: "Sauce",
        rawText: "1 tsp pepper",
      },
      {
        ...base.ingredientLines[0]!,
        id: "ingredient-garnish",
        section: "Garnish",
        rawText: "fresh herbs",
      },
    ],
    steps: [
      { ...base.steps[0]!, id: "step-ungrouped", section: null },
      { ...base.steps[0]!, id: "step-sauce", section: "Sauce" },
      { ...base.steps[0]!, id: "step-garnish", section: "Garnish" },
    ],
  });
}

export const FiveUnmatchedFoods: Story = {
  args: {
    initialRecipe: recipe({
      ingredientLines: Array.from({ length: 5 }, (_, index) => ({
        id: `00000000-0000-0000-0000-00000000001${index}`,
        position: index,
        section: null,
        quantityMin: null,
        quantityMax: null,
        quantityRaw: null,
        unit: null,
        foodId: null,
        foodName: "",
        prepNote: "",
        rawText: `Unknown ingredient ${index + 1}`,
        matchState: "unmatched" as const,
        foodText: `unknown ingredient ${index + 1}`,
        candidateFoods: [],
        candidateFoodNames: [],
      })),
    }),
  },
};

export const PhotoSource: Story = {
  args: {
    initialRecipe: recipe({
      sources: [
        {
          kind: "image",
          blobId: "00000000-0000-0000-0000-000000000006",
          readerText: null,
          structuredData: null,
          mappedData: null,
        },
      ],
    }),
  },
};

export const UnsavedChanges: Story = {
  render: () => <UnsavedChangesStory />,
};

function UnsavedChangesStory() {
  const { t } = useTranslation();
  return (
    <>
      <ReviewEditor
        initialRecipe={recipe()}
        units={units}
        disableNavigationGuard
        onSave={async () => ({ recipe: recipe(), stale: false })}
        onDiscard={async () => {}}
      />
      <UnsavedChangesDialog
        open
        onStay={() => {}}
        onLeave={() => {}}
        title={t("review:unsavedDialog.title")}
        description={t("review:unsavedDialog.description")}
        stayLabel={t("review:unsavedDialog.stay")}
        leaveLabel={t("review:unsavedDialog.leave")}
      />
    </>
  );
}
