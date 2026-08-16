import type { Meta, StoryObj } from "@storybook/react";

import { LibraryGrid, type LibraryCard } from "./library-grid";

/** Library grid states (breadcrumb-2dn.14, mockup 4a/4d/4e/4f): populated,
 * filtered, drafts-only, empty, loading. The grid is presentational —
 * stories feed cards and callbacks directly, no tRPC/query providers. The
 * fixed-height wrapper gives the virtualizer a scroll viewport. */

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

const meta = {
  title: "features/LibraryGrid",
  component: LibraryGrid,
  parameters: {
    layout: "fullscreen",
  },
  decorators: [
    (Story) => (
      <div className="h-screen">
        <Story />
      </div>
    ),
  ],
  args: {
    loadedCount: 12,
    isLoading: false,
    hasMore: true,
    isFetchingMore: false,
    filterQuery: "",
    onFilterChange: () => {},
    draftsOnly: false,
    onDraftsOnlyChange: () => {},
    onOpen: () => {},
    onCapture: () => {},
    onLoadMore: () => {},
  },
} satisfies Meta<typeof LibraryGrid>;

export default meta;
type Story = StoryObj<typeof meta>;

const TWELVE = Array.from({ length: 12 }, (_, i) => card(i + 1));

export const Populated: Story = {
  args: {
    cards: TWELVE,
  },
};

export const WithActiveFilter: Story = {
  args: {
    cards: [
      card(1, { title: "Tomato soup" }),
      card(2, { title: "Potato soup" }),
    ],
    filterQuery: "soup",
    hasMore: true,
  },
};

export const NoFilterMatches: Story = {
  args: {
    cards: [],
    filterQuery: "zzz",
    hasMore: false,
  },
};

export const DraftsOnly: Story = {
  args: {
    cards: TWELVE.filter((c) => c.state === "draft"),
    loadedCount: 4,
    draftsOnly: true,
    hasMore: false,
  },
};

export const Empty: Story = {
  args: {
    cards: [],
    loadedCount: 0,
    hasMore: false,
  },
};

export const Loading: Story = {
  args: {
    cards: [],
    isLoading: true,
    hasMore: false,
  },
};
