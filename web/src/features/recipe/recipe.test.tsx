import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import i18n from "@/i18n";
import { RecipeDetail } from "./recipe-detail";
import {
  draftFromRecipe,
  normaliseSection,
  patchFromDraft,
  type RecipeDocumentSource,
} from "./recipe-document";
import { blankRecipeDraft, type RecipeRecord } from "./recipe-editor";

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

  it("renders an unparsed quantity line as body text, not in the quantity column", () => {
    const base = recipe().ingredientLines[0]!;
    const rawLine = "a handful of walnuts or almonds, chopped";
    const { container } = render(
      <RecipeDetail
        recipe={recipe({
          ingredientLines: [
            {
              ...base,
              quantityRaw: rawLine,
              foodName: "walnuts",
              prepNote: "chopped",
            },
            {
              ...base,
              id: "00000000-0000-0000-0000-000000000007",
              position: 1,
              // The editor never clears quantityRaw, so a structured
              // quantity entered later must still win over the stale line.
              quantityMin: "2",
              quantityRaw: "2 – 3 cm ginger",
              foodName: "ginger",
            },
          ],
        })}
        units={[]}
        canDelete={false}
        onEdit={() => {}}
        onArchive={async () => {}}
        onDelete={async () => {}}
      />,
    );

    const quantities = [...container.querySelectorAll(".type-numeric")].map(
      (node) => node.textContent,
    );
    expect(quantities).not.toContain(rawLine);
    expect(screen.getAllByText(rawLine)).not.toHaveLength(0);
    expect(screen.queryAllByText("walnuts")).toHaveLength(0);
    expect(quantities).toContain("2");
    expect(screen.getAllByText("ginger")).not.toHaveLength(0);
  });

  it("plays a stored Instagram source and keeps its original link", () => {
    render(
      <RecipeDetail
        recipe={recipe({
          sources: [
            {
              id: "video-source",
              kind: "video",
              url: "https://www.instagram.com/reel/RECIPE/",
              blobId: "video-blob",
              readerText:
                "Instagram caption:\n2 eggs\n\nSpoken audio transcript:\nWhisk.",
              capturedAt: "2026-08-01T00:00:00.000Z",
            },
          ],
        })}
        units={[]}
        canDelete={false}
        onEdit={() => {}}
        onArchive={async () => {}}
        onDelete={async () => {}}
      />,
    );

    expect(screen.getByLabelText("Original source video")).toHaveAttribute(
      "src",
      "/api/blobs/video-blob",
    );
    expect(
      screen.getByRole("link", { name: "Open original page" }),
    ).toHaveAttribute("href", "https://www.instagram.com/reel/RECIPE/");
  });

  it("localizes the current-user attribution in Polish", async () => {
    await i18n.changeLanguage("pl");
    render(
      <RecipeDetail
        recipe={recipe({
          authorUserId: "current-user",
          authorDisplayName: "You",
          createdAt: new Date().toISOString(),
        })}
        units={[]}
        canDelete={false}
        currentUserId="current-user"
        onEdit={() => {}}
        onArchive={async () => {}}
        onDelete={async () => {}}
      />,
    );

    expect(screen.getByText("Dodano dzisiaj przez Ciebie")).toBeInTheDocument();
  });

  it("reacquires the wake lock when the recipe becomes visible again", async () => {
    const request = vi.fn(() =>
      Promise.resolve({ release: vi.fn(() => Promise.resolve()) }),
    );
    const previousWakeLock = (navigator as Navigator & { wakeLock?: unknown })
      .wakeLock;
    Object.defineProperty(navigator, "wakeLock", {
      configurable: true,
      value: { request },
    });

    try {
      const user = userEvent.setup();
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

      await user.click(screen.getByRole("switch"));
      await waitFor(() => expect(request).toHaveBeenCalledTimes(1));

      document.dispatchEvent(new Event("visibilitychange"));
      await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    } finally {
      if (previousWakeLock === undefined) {
        Reflect.deleteProperty(navigator, "wakeLock");
      } else {
        Object.defineProperty(navigator, "wakeLock", {
          configurable: true,
          value: previousWakeLock,
        });
      }
    }
  });

  it("keeps the desktop recipe hero at 220px", () => {
    render(
      <RecipeDetail
        recipe={recipe({
          mainImageId: "recipe-image",
          images: [
            {
              id: "recipe-image",
              blobId: "blob",
              position: 0,
              url: "/api/blobs/blob",
              thumbUrl: null,
            },
          ],
        })}
        units={[]}
        canDelete={false}
        onEdit={() => {}}
        onArchive={async () => {}}
        onDelete={async () => {}}
      />,
    );

    expect(
      screen.getByRole("button", { name: "Open recipe image gallery" }),
    ).toHaveClass("md:h-[220px]");
  });

  it("opens the gallery and switches the large image from thumbnails", async () => {
    const user = userEvent.setup();
    render(
      <RecipeDetail
        recipe={recipe({
          mainImageId: "recipe-image",
          images: [
            {
              id: "recipe-image",
              blobId: "blob",
              position: 0,
              url: "/api/blobs/blob",
              thumbUrl: null,
            },
            {
              id: "recipe-image-2",
              blobId: "blob-2",
              position: 1,
              url: "/api/blobs/blob-2",
              thumbUrl: "/api/blobs/blob-2/thumb",
            },
          ],
        })}
        units={[]}
        canDelete={false}
        onEdit={() => {}}
        onArchive={async () => {}}
        onDelete={async () => {}}
      />,
    );

    const hero = screen.getByRole("button", {
      name: "Open recipe image gallery",
    });
    await user.click(hero);
    const dialog = screen.getByRole("dialog", { name: "Recipe image gallery" });

    expect(
      within(dialog).getByRole("img", { name: "Weeknight soup" }),
    ).toHaveAttribute("src", "/api/blobs/blob");
    const galleryImage2 = within(dialog).getByRole("button", {
      name: "Gallery image 2",
    });
    expect(galleryImage2).toHaveClass("cursor-pointer");
    await user.click(galleryImage2);

    expect(
      within(dialog).getByRole("img", { name: "Weeknight soup" }),
    ).toHaveAttribute("src", "/api/blobs/blob-2");
    expect(hero.querySelector("img")).toHaveAttribute("src", "/api/blobs/blob");
    expect(
      within(dialog).getByRole("button", { name: "Gallery image 2" }),
    ).toHaveAttribute("aria-pressed", "true");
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
    const source: RecipeDocumentSource = {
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
    };
    const draft = draftFromRecipe(source);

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

    const patch3 = patchFromDraft(
      {
        ...draft,
        steps: [{ key: "s1", text: "Step", section: "  Sauce  " }],
      },
      "draft",
    );
    expect(patch3.steps[0]!.section).toBe("Sauce");
    expect(normaliseSection("Sauce: :")).toBe("Sauce");
    expect(normaliseSection("Time: 10")).toBe("Time: 10");

    const loaded = draftFromRecipe({
      ...source,
      steps: [{ id: "s1", position: 0, text: "Step", section: "Sauce:" }],
    });
    expect(loaded.steps[0]!.section).toBe("Sauce");
  });

  it("renders contiguous ingredient and step section runs", () => {
    const base = recipe();
    render(
      <RecipeDetail
        recipe={recipe({
          ingredientLines: [
            { ...base.ingredientLines[0]!, id: "line-0", section: null },
            { ...base.ingredientLines[0]!, id: "line-1", section: "Sauce" },
            { ...base.ingredientLines[0]!, id: "line-2", section: "Sauce" },
            { ...base.ingredientLines[0]!, id: "line-3", section: "Garnish" },
          ],
          steps: [
            { ...base.steps[0]!, id: "step-0", section: null },
            { ...base.steps[0]!, id: "step-1", section: "Prep" },
            { ...base.steps[0]!, id: "step-2", section: "Finish" },
          ],
        })}
        units={[]}
        canDelete={false}
        onEdit={() => {}}
        onArchive={async () => {}}
        onDelete={async () => {}}
      />,
    );

    // Desktop and mobile surfaces each render the same grouped document.
    const sauceHeadings = screen.getAllByRole("heading", { name: "Sauce" });
    expect(sauceHeadings).toHaveLength(2);
    expect(sauceHeadings[0]!.parentElement).toHaveClass(
      "recipe-print-section",
      "break-inside-avoid",
    );
    expect(sauceHeadings[0]).toHaveClass("recipe-print-section-heading");
    expect(screen.getAllByRole("heading", { name: "Garnish" })).toHaveLength(2);
    expect(screen.getAllByRole("heading", { name: "Prep" })).toHaveLength(1);
    expect(screen.getAllByRole("heading", { name: "Finish" })).toHaveLength(1);
    // Step numbering runs across sections, so the second section starts at
    // 2 rather than restarting at 1.
    expect(
      screen.getAllByRole("button", { name: "Go to step 2" }),
    ).toHaveLength(1);
    expect(
      screen.getAllByRole("button", { name: "Go to step 3" }),
    ).toHaveLength(1);
  });
});
