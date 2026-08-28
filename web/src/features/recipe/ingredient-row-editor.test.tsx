import * as React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import i18n from "@/i18n";
import type { IngredientSortableProps } from "./ingredient-row-editor";
import {
  IngredientRowEditor,
  type EditableIngredient,
} from "./ingredient-row-editor";

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
}));

vi.mock("@/trpc/client", () => ({
  api: {
    foods: {
      create: {
        mutationOptions: (options: Record<string, unknown>) => ({
          mutationFn: mocks.create,
          ...options,
        }),
      },
      search: {
        queryOptions: (input: unknown) => ({
          queryKey: ["foods", "search", input],
          queryFn: async () => ({ items: [] }),
        }),
      },
    },
  },
}));

const initialIngredient: EditableIngredient = {
  key: "ingredient",
  section: null,
  quantityMin: "1",
  quantityMax: "",
  quantityRaw: null,
  unit: null,
  foodId: null,
  foodName: "",
  prepNote: "",
  rawText: "oliwa z oliwek",
  matchState: "unmatched",
  foodText: "oliwa z oliwek",
  suggestions: [],
  nameSuggestions: ["oliwa z oliwek"],
};

const sortable: IngredientSortableProps = {
  setNodeRef: () => {},
  setActivatorNodeRef: () => {},
  attributes: {} as IngredientSortableProps["attributes"],
  listeners: {} as IngredientSortableProps["listeners"],
  style: {},
  isDragging: false,
};

function renderEditor() {
  function Editor() {
    const [ingredient, setIngredient] =
      React.useState<EditableIngredient>(initialIngredient);

    return (
      <IngredientRowEditor
        id="ingredient"
        ingredient={ingredient}
        units={[]}
        language="pl"
        namespace="review"
        onChange={(patch) =>
          setIngredient((current) => ({ ...current, ...patch }))
        }
        onRemove={() => {}}
        sortable={sortable}
      />
    );
  }

  render(
    <QueryClientProvider client={new QueryClient()}>
      <Editor />
    </QueryClientProvider>,
  );
}

describe("ingredient food suggestions", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
    mocks.create.mockReset();
    mocks.create.mockResolvedValue({
      created: false,
      food: { id: "existing-food", displayName: "oliwa z oliwek" },
    });
  });

  it("attaches an existing food returned by duplicate-safe creation", async () => {
    const user = userEvent.setup();
    renderEditor();

    await user.click(screen.getByRole("button", { name: "oliwa z oliwek" }));

    await waitFor(() => {
      expect(screen.getByDisplayValue("oliwa z oliwek")).toBeInTheDocument();
    });
    expect(mocks.create.mock.calls[0]?.[0]).toEqual({
      displayName: "oliwa z oliwek",
      language: "pl",
      forceCreate: true,
    });
    expect(screen.queryByText("No match yet:")).not.toBeInTheDocument();
    expect(
      screen.queryByText("Couldn't create that food. Try again."),
    ).not.toBeInTheDocument();
  });

  it("keeps showing creation errors unrelated to duplicate reuse", async () => {
    mocks.create.mockRejectedValueOnce(new Error("network failure"));
    const user = userEvent.setup();
    renderEditor();

    await user.click(screen.getByRole("button", { name: "oliwa z oliwek" }));

    expect(
      await screen.findByText("Couldn't create that food. Try again."),
    ).toBeInTheDocument();
    expect(screen.getByText("No match yet:")).toBeInTheDocument();
  });
});
