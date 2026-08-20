import type { Meta, StoryObj } from "@storybook/react";

import {
  FoodsEmptyState,
  FoodsFilterEmptyState,
  FoodsTable,
  type FoodRow,
} from "./foods-table";
import { MergeConfirmDialog, type MergePreview } from "./merge-dialog";
import { FoodDrawer } from "./food-drawer";

/**
 * Food database screen states (breadcrumb-raz.26, UI_DESIGN §9.3). The
 * screen is undesigned (no mockup — see the issue notes), so these stories
 * pin the behaviours the issue specifies: the table with its five columns +
 * admin selection, inline rename, both empty states, the destructive merge
 * confirm with its three preview facts, and the detail drawer.
 * All components are presentational — stories feed rows and callbacks
 * directly, no tRPC/query providers.
 */

function food(id: number, overrides: Partial<FoodRow> = {}): FoodRow {
  return {
    id: `00000000-0000-0000-0000-${String(id).padStart(12, "0")}`,
    displayName: `Food ${id}`,
    language: id % 2 === 0 ? "pl" : "en",
    dataState: ["complete", "partial", "missing"][
      id % 3
    ] as FoodRow["dataState"],
    usageCount: id * 3,
    hasNutrition: id % 2 === 0,
    ...overrides,
  };
}

const TWENTY = Array.from({ length: 20 }, (_, i) => food(i + 1));
const first = TWENTY[0] ?? food(1);
const second = TWENTY[1] ?? food(2);

const meta = {
  title: "features/FoodsTable",
  component: FoodsTable,
  parameters: {
    layout: "fullscreen",
  },
  decorators: [
    (Story) => (
      <div className="mx-auto max-w-(--content-max) p-6">
        <Story />
      </div>
    ),
  ],
  args: {
    rows: TWENTY,
    isLoading: false,
    loadedCount: 20,
    isAdmin: true,
    selection: {},
    onSelectionChange: () => {},
    mergingSourceId: null,
    onPickMergeTarget: () => {},
    onCancelPickMergeTarget: () => {},
    renameTargetId: null,
    onRenameStart: () => {},
    onRenameCancel: () => {},
    onRenameCommit: () => {},
    onOpenDetail: () => {},
    onMergeInto: () => {},
    onDelete: () => {},
  },
} satisfies Meta<typeof FoodsTable>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Populated: Story = {};

export const Renaming: Story = {
  args: {
    renameTargetId: first.id,
  },
};

export const TwoSelected: Story = {
  args: {
    selection: { [first.id]: true, [second.id]: true },
  },
};

export const PickingMergeTarget: Story = {
  args: {
    mergingSourceId: first.id,
  },
};

export const NonAdmin: Story = {
  args: {
    isAdmin: false,
  },
};

export const EmptyDatabase: Story = {
  render: () => <FoodsEmptyState />,
};

export const FilterNoMatches: Story = {
  render: () => <FoodsFilterEmptyState />,
};

// CSF3 attached-story metas (storybook auto-attaches stories to these
// objects via the StoryObj<typeof x> references below).
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const mergePreviewMeta: Meta<typeof MergeConfirmDialog> = {
  title: "features/MergeConfirmDialog",
  component: MergeConfirmDialog,
  parameters: {
    layout: "centered",
  },
  args: {
    open: true,
    winnerName: "Cottage cheese",
    loserName: "Twarożek",
    isFetching: false,
    hasError: false,
    isConfirming: false,
    onConfirm: () => {},
    onCancel: () => {},
  },
};

export const MergeConfirm: StoryObj<typeof mergePreviewMeta> = {
  args: {
    preview: {
      winner: { id: "w", displayName: "Cottage cheese", language: "en" },
      loser: { id: "l", displayName: "Twarożek", language: "pl" },
      affectedLines: 14,
      aliasesToCreate: ["twarożek", "twaróg wiejski", "cottage cheese"],
    } satisfies MergePreview,
  },
  render: (args) => <MergeConfirmDialog {...args} />,
};

export const MergeConfirmLoading: StoryObj<typeof mergePreviewMeta> = {
  args: {
    preview: undefined,
    isFetching: true,
  },
  render: (args) => <MergeConfirmDialog {...args} />,
};

export const MergeConfirmNoAliases: StoryObj<typeof mergePreviewMeta> = {
  args: {
    preview: {
      winner: { id: "w", displayName: "Butter", language: "en" },
      loser: { id: "l", displayName: "Butter", language: "en" },
      affectedLines: 1,
      aliasesToCreate: [],
    } satisfies MergePreview,
  },
  render: (args) => <MergeConfirmDialog {...args} />,
};

// eslint-disable-next-line @typescript-eslint/no-unused-vars
const drawerMeta: Meta<typeof FoodDrawer> = {
  title: "features/FoodDrawer",
  component: FoodDrawer,
  parameters: {
    layout: "fullscreen",
  },
  args: {
    open: true,
    usageHasMore: false,
    isFetchingUsage: false,
    onLoadMoreUsage: () => {},
    onOpenRecipe: () => {},
    onClose: () => {},
  },
};

export const DrawerWithUsage: StoryObj<typeof drawerMeta> = {
  args: {
    food: {
      id: "00000000-0000-0000-0000-000000000001",
      displayName: "Twarożek",
      language: "pl",
      dataState: "partial",
      createdAt: new Date("2026-07-15T10:00:00Z").toISOString(),
      aliases: ["twaróg wiejski", "ser biały"],
      usageCount: 3,
    },
    usage: [
      {
        id: "r1",
        title: "Naleśniki z twarogiem",
        language: "pl",
        state: "reviewed",
        createdAt: new Date("2026-07-20T10:00:00Z").toISOString(),
      },
      {
        id: "r2",
        title: "Cheesecake",
        language: "en",
        state: "draft",
        createdAt: new Date("2026-07-22T10:00:00Z").toISOString(),
      },
    ],
  },
  render: (args) => <FoodDrawer {...args} />,
};

export const DrawerUnused: StoryObj<typeof drawerMeta> = {
  args: {
    food: {
      id: "00000000-0000-0000-0000-000000000002",
      displayName: "Sumac",
      language: "en",
      dataState: "missing",
      createdAt: new Date("2026-08-01T10:00:00Z").toISOString(),
      aliases: [],
      usageCount: 0,
    },
    usage: [],
  },
  render: (args) => <FoodDrawer {...args} />,
};
