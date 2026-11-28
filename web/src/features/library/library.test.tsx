import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import i18n from "@/i18n";
import {
  chunkCards,
  columnsForWidth,
  LibraryGrid,
  type LibraryCard,
} from "./library-grid";

/**
 * Library grid tests (breadcrumb-2dn.14). jsdom has no layout engine, so the
 * virtualizer's measurements are mocked: the scroll container reports
 * 1120×720, the grid wrapper 1120 wide (4 columns), and every virtual row
 * reports the same 316px height as the estimate — which keeps the mocks
 * honest: only the visible row band + overscan is mounted, exactly like a
 * browser, and the tests assert that.
 */

// An arbitrary stand-in for the measured row height — jsdom measures
// nothing, so estimate and "measured" value are both this number.
const ROW_H = 316;

function card(id: number, overrides: Partial<LibraryCard> = {}): LibraryCard {
  return {
    id: `00000000-0000-0000-0000-${String(id).padStart(12, "0")}`,
    title: `Recipe ${id}`,
    servings: id % 2 === 0 ? "4" : null,
    state: id % 3 === 0 ? "draft" : "reviewed",
    mainImageThumbUrl: `/api/blobs/${id}/thumb`,
    ...overrides,
  };
}

function mockLayout() {
  const rect = (width: number, height: number) => ({
    x: 0,
    y: 0,
    width,
    height,
    top: 0,
    left: 0,
    right: width,
    bottom: height,
    toJSON: () => ({}),
  });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      if (this.hasAttribute("data-grid-width")) return rect(1120, 720);
      return rect(0, 0);
    },
  );
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return this.hasAttribute("data-scroll-container") ? 1120 : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
    configurable: true,
    get(this: HTMLElement) {
      if (this.hasAttribute("data-scroll-container")) return 720;
      if (this.hasAttribute("data-virtual-row")) return ROW_H;
      return 0;
    },
  });
  // virtual-core >= 3.19 sizes the scroll viewport from clientWidth/
  // clientHeight (rows are still measured with offsetHeight above).
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return this.hasAttribute("data-scroll-container") ? 1120 : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return this.hasAttribute("data-scroll-container") ? 720 : 0;
    },
  });
}

function renderGrid(props: Partial<Parameters<typeof LibraryGrid>[0]> = {}) {
  const defaults = {
    cards: [] as LibraryCard[],
    loadedCount: 0,
    isLoading: false,
    hasMore: false,
    isFetchingMore: false,
    filterQuery: "",
    onFilterChange: vi.fn(),
    draftsOnly: false,
    onDraftsOnlyChange: vi.fn(),
    onOpen: vi.fn(),
    onCapture: vi.fn(),
    onLoadMore: vi.fn(),
  };
  const all = { ...defaults, ...props };
  return { ...all, ...render(<LibraryGrid {...all} />) };
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  mockLayout();
});

afterEach(() => {
  vi.restoreAllMocks();
  // innerWidth is stubbed by the phone-layout test; leaking it would put
  // every test after it into the mobile branch.
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLElement.prototype, "offsetWidth");
  Reflect.deleteProperty(HTMLElement.prototype, "offsetHeight");
  Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
  Reflect.deleteProperty(HTMLElement.prototype, "clientHeight");
});

describe("chunkCards / columnsForWidth", () => {
  it("splits cards into grid rows of `columns`", () => {
    const cards = Array.from({ length: 10 }, (_, i) => i);
    expect(chunkCards(cards, 3)).toEqual([
      [0, 1, 2],
      [3, 4, 5],
      [6, 7, 8],
      [9],
    ]);
    expect(chunkCards([], 4)).toEqual([]);
  });

  it("picks 4 columns at desktop, 3 at tablet, 2 on phones", () => {
    expect(columnsForWidth(1120)).toBe(4);
    // Screen 4a's own grid width at a 1280 viewport — must be four columns.
    expect(columnsForWidth(984)).toBe(4);
    expect(columnsForWidth(900)).toBe(3);
    expect(columnsForWidth(500)).toBe(2);
  });
});

describe("LibraryGrid rendering", () => {
  it("renders title, servings and a draft badge only for drafts", () => {
    renderGrid({
      cards: [card(1), card(3), card(4)],
      loadedCount: 3,
    });
    expect(screen.getByText("Recipe 1")).toBeInTheDocument();
    expect(screen.getByText("Draft")).toBeInTheDocument(); // 3 is draft
    expect(screen.getByText("4 servings")).toBeInTheDocument(); // 4 is even
    // 1 (even, reviewed) has servings but no draft badge: one "Draft" only.
    expect(screen.getAllByText("Draft")).toHaveLength(1);
  });

  it("renders free-form servings text verbatim", () => {
    renderGrid({
      cards: [card(2, { servings: "8 - 10 kotletów" })],
      loadedCount: 1,
    });
    expect(screen.getByText("8 - 10 kotletów")).toBeInTheDocument();
  });

  it("only ever renders thumb derivative URLs, never full blobs", () => {
    renderGrid({ cards: [card(1), card(2)], loadedCount: 2 });
    const images = screen.getAllByRole("img");
    expect(images.length).toBeGreaterThan(0);
    for (const img of images) {
      expect(img.getAttribute("src")).toMatch(/\/api\/blobs\/.+\/thumb$/);
    }
  });

  it("shows a glyph placeholder for cards without a thumbnail", () => {
    renderGrid({
      cards: [card(1, { mainImageThumbUrl: null })],
      loadedCount: 1,
    });
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
  });

  it("shows the first-run empty state with a capture action", () => {
    const { onCapture } = renderGrid({ cards: [], loadedCount: 0 });
    expect(screen.getByText("Nothing on this shelf yet")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Add your first/ }));
    expect(onCapture).toHaveBeenCalled();
  });

  it("shows grid-shaped skeletons while loading", () => {
    const { container } = renderGrid({ isLoading: true });
    expect(screen.getByRole("status")).toBeInTheDocument();
    expect(container.querySelectorAll('[data-slot="skeleton"]').length).toBe(
      24,
    ); // 8 placeholder cards × image + title + meta bars
  });

  it("mounts only the visible row band plus overscan", () => {
    renderGrid({
      cards: Array.from({ length: 40 }, (_, i) => card(i + 1)),
      loadedCount: 40,
    });
    // 720px scrollport / 316px rows → 3 rows visible + 4 overscan → 7 rows
    // (28 cards) mounted. Row 8+ (cards 29–40) must NOT be in the DOM.
    expect(screen.getByText("Recipe 1")).toBeInTheDocument();
    expect(screen.getByText("Recipe 28")).toBeInTheDocument();
    expect(screen.queryByText("Recipe 29")).not.toBeInTheDocument();
    expect(screen.queryByText("Recipe 40")).not.toBeInTheDocument();
  });
});

describe("client-side title filter", () => {
  it("narrows loaded cards instantly and states its scope", () => {
    const cards = [
      card(1, { title: "Tomato soup" }),
      card(2, { title: "Potato soup" }),
      card(3, { title: "Apple pie" }),
    ];
    const { rerender, onFilterChange } = renderGrid({ cards, loadedCount: 3 });
    expect(screen.getByText("Apple pie")).toBeInTheDocument();

    const input = screen.getByPlaceholderText("Filter by title");
    fireEvent.change(input, { target: { value: "soup" } });
    expect(onFilterChange).toHaveBeenCalledWith("soup");
    rerender(
      <LibraryGrid
        cards={[cards[0]!, cards[1]!]}
        loadedCount={3}
        isLoading={false}
        hasMore={false}
        isFetchingMore={false}
        filterQuery="soup"
        onFilterChange={onFilterChange}
        draftsOnly={false}
        onDraftsOnlyChange={() => {}}
        onOpen={() => {}}
        onCapture={() => {}}
        onLoadMore={() => {}}
      />,
    );
    expect(screen.getByText("Tomato soup")).toBeInTheDocument();
    expect(screen.queryByText("Apple pie")).not.toBeInTheDocument();
    expect(
      screen.getByText(/Filtering loaded recipes — 2 of 3 match/),
    ).toBeInTheDocument();
  });

  it("says the filter only covers loaded pages and offers load more", () => {
    renderGrid({
      cards: [card(1, { title: "Tomato soup" })],
      loadedCount: 40,
      hasMore: true,
      filterQuery: "soup",
    });
    expect(screen.getByText(/load more to search further/)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Load more/ }),
    ).toBeInTheDocument();
  });

  it("shows the no-matches state when the filter hits nothing loaded", () => {
    renderGrid({ cards: [], loadedCount: 40, filterQuery: "zzz" });
    expect(screen.getByText("Nothing matches that filter")).toBeInTheDocument();
  });
});

describe("draft toggle", () => {
  it("reports the checkbox change to the page", () => {
    const { onDraftsOnlyChange } = renderGrid({
      cards: [card(1)],
      loadedCount: 1,
    });
    fireEvent.click(screen.getByRole("checkbox", { name: "Drafts only" }));
    expect(onDraftsOnlyChange).toHaveBeenCalledWith(true);
  });
});

describe("filter placement", () => {
  // The filter and Add recipe are published into the 56px top bar via
  // PageActions (screen 4a). No provider is mounted here, so PageActions
  // falls back to rendering inline — which is exactly what makes the split
  // observable: on the phone (4f) the grid publishes nothing to the bar and
  // stacks the filter under the title instead.
  it("publishes the filter and add action to the top bar on desktop", () => {
    renderGrid({ cards: [card(1)], loadedCount: 1 });
    expect(screen.getByPlaceholderText("Filter by title")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Add recipe" }),
    ).toBeInTheDocument();
  });

  it("keeps the filter in the page header on the phone", () => {
    vi.stubGlobal("innerWidth", 480);
    vi.stubGlobal(
      "matchMedia",
      vi.fn().mockReturnValue({
        matches: true,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
    );
    renderGrid({ cards: [card(1)], loadedCount: 1 });
    // Still one filter, never two — filterRef must point at a single field.
    expect(screen.getAllByPlaceholderText("Filter by title")).toHaveLength(1);
    // The bar keeps its own Add recipe on a phone, so the grid publishes none.
    expect(
      screen.queryByRole("button", { name: "Add recipe" }),
    ).not.toBeInTheDocument();
  });
});

describe("keyboard navigation", () => {
  it("focuses the filter on /", () => {
    renderGrid({ cards: [card(1)], loadedCount: 1 });
    const input = screen.getByPlaceholderText("Filter by title");
    expect(input).not.toHaveFocus();
    fireEvent.keyDown(window, { key: "/" });
    expect(input).toHaveFocus();
  });

  it("does not steal / while typing in the filter", () => {
    renderGrid({ cards: [card(1)], loadedCount: 1 });
    const input = screen.getByPlaceholderText("Filter by title");
    input.focus();
    fireEvent.keyDown(input, { key: "/" });
    expect(input).toHaveFocus();
  });

  it("moves card focus with arrows and opens with Enter", () => {
    const cards = Array.from({ length: 9 }, (_, i) => card(i + 1));
    const { onOpen } = renderGrid({ cards, loadedCount: 9 });
    const grid = screen.getByRole("grid");

    fireEvent.keyDown(grid, { key: "ArrowDown" });
    fireEvent.keyDown(grid, { key: "ArrowDown" });
    // focusIndex 0 → 4 (second row, first column)
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.keyDown(grid, { key: "Enter" });
    expect(onOpen).toHaveBeenCalledWith(cards[4]!.id);
  });

  it("clamps arrow movement to the grid bounds", () => {
    const cards = Array.from({ length: 3 }, (_, i) => card(i + 1));
    const { onOpen } = renderGrid({ cards, loadedCount: 3 });
    const grid = screen.getByRole("grid");

    fireEvent.keyDown(grid, { key: "ArrowLeft" }); // -1 → 0
    fireEvent.keyDown(grid, { key: "ArrowLeft" }); // clamped at 0
    fireEvent.keyDown(grid, { key: "Enter" });
    expect(onOpen).toHaveBeenCalledWith(cards[0]!.id);

    fireEvent.keyDown(grid, { key: "End" });
    fireEvent.keyDown(grid, { key: "Enter" });
    expect(onOpen).toHaveBeenCalledWith(cards[2]!.id); // End → last card
  });

  it("opens a card on plain click", () => {
    const cards = [card(1)];
    const { onOpen } = renderGrid({ cards, loadedCount: 1 });
    fireEvent.click(screen.getByText("Recipe 1"));
    expect(onOpen).toHaveBeenCalledWith(cards[0]!.id);
  });
});
