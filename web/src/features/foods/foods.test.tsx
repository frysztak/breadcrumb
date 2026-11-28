import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { queryClient } from "@/shared/lib/query-client";
import {
  FoodsEmptyState,
  FoodsFilterEmptyState,
  FoodsTable,
  type FoodRow,
} from "./foods-table";
import { MergeConfirmDialog } from "./merge-dialog";
import { FoodDrawer } from "./food-drawer";
import { FoodsPage } from "./index";

// ---------------------------------------------------------------------------
// Page-level mocks: the tRPC options proxy, auth.me, and the toast manager.
// The page is the wiring half (raz.26) — these mocks pin its contract with
// the API while the component tests below pin presentation. The list mock
// is backed by a tiny "server" store so invalidation+refetch behaves like
// the real API (a rename that succeeded comes back renamed).
// ---------------------------------------------------------------------------

const mocks = vi.hoisted(() => {
  const store = {
    f1: "Tomato",
    f2: "Onion",
    f3: "Salt",
    removed: new Set<string>(),
  };
  const list = vi.fn(async () => ({
    items: [
      {
        id: "f1",
        displayName: store.f1,
        language: "en",
        dataState: "partial" as const,
        usageCount: 2,
        hasNutrition: false,
        createdAt: new Date("2026-01-01T00:00:00Z"),
      },
      {
        id: "f2",
        displayName: store.f2,
        language: "en",
        dataState: "complete" as const,
        usageCount: 5,
        hasNutrition: true,
        createdAt: new Date("2026-01-02T00:00:00Z"),
      },
      {
        id: "f3",
        displayName: store.f3,
        language: "pl",
        dataState: "missing" as const,
        usageCount: 0,
        hasNutrition: false,
        createdAt: new Date("2026-01-03T00:00:00Z"),
      },
    ].filter((item) => !store.removed.has(item.id)),
    nextCursor: null,
  }));
  const update = vi.fn(async ({ displayName }: { displayName: string }) => {
    store.f1 = displayName;
    return {
      food: {
        id: "f1",
        displayName,
        language: "en",
        dataState: "partial",
        createdAt: new Date("2026-01-01T00:00:00Z"),
      },
    };
  });
  const preview = vi.fn(async () => ({
    winner: { id: "f1", displayName: "Tomato", language: "en" },
    loser: { id: "f3", displayName: "Salt", language: "pl" },
    affectedLines: 3,
    aliasesToCreate: ["sól kuchenna"],
  }));
  const merge = vi.fn();
  const deleteFood = vi.fn(async ({ id }: { id: string }) => {
    store.removed.add(id);
    return { ok: true };
  });
  const byId = vi.fn(async () => ({
    // The requested id may have been merged away; byId resolves it to the
    // winner (mirrors the router's food_redirects follow).
    id: "f1-resolved",
    displayName: "Tomato",
    language: "en",
    dataState: "partial",
    createdAt: new Date("2026-01-01T00:00:00Z"),
    aliases: ["pomidor malinowy"],
    usageCount: 2,
  }));
  const usage = vi.fn(async () => ({
    items: [],
    nextCursor: null,
  }));
  const toast = vi.fn();
  const user = { role: "user" as "user" | "admin" };
  return {
    store,
    list,
    update,
    preview,
    merge,
    deleteFood,
    byId,
    usage,
    toast,
    user,
  };
});

vi.mock("@/trpc/client", () => ({
  api: {
    foods: {
      list: {
        infiniteQueryOptions: (input: unknown, opts: unknown) => ({
          queryKey: ["foods", "list", input],
          queryFn: mocks.list,
          initialPageParam: null,
          ...(opts as object),
        }),
        infiniteQueryFilter: () => ({ queryKey: ["foods", "list"] }),
      },
      pathFilter: () => ({ queryKey: ["foods"] }),
      update: {
        mutationOptions: (opts: unknown) => ({
          mutationFn: mocks.update,
          ...(opts as object),
        }),
      },
      delete: {
        mutationOptions: (opts: unknown) => ({
          mutationFn: mocks.deleteFood,
          ...(opts as object),
        }),
      },
      mergePreview: {
        queryOptions: (input: unknown) => ({
          queryKey: ["foods", "mergePreview", input],
          queryFn: mocks.preview,
        }),
      },
      merge: {
        mutationOptions: (opts: unknown) => ({
          mutationFn: mocks.merge,
          ...(opts as object),
        }),
      },
      byId: {
        queryOptions: (input: unknown) => ({
          queryKey: ["foods", "byId", input],
          queryFn: mocks.byId,
        }),
      },
      usage: {
        infiniteQueryOptions: (input: unknown, opts: unknown) => ({
          queryKey: ["foods", "usage", input],
          queryFn: mocks.usage,
          initialPageParam: null,
          ...(opts as object),
        }),
      },
    },
    recipes: {
      pathFilter: () => ({ queryKey: ["recipes"] }),
    },
  },
}));

vi.mock("@/features/auth/use-auth", () => ({
  useAuth: () => ({ user: mocks.user, isPending: false }),
}));

vi.mock("@tanstack/react-router", () => ({
  useRouter: () => ({ navigate: vi.fn() }),
}));

vi.mock("@/shared/components/ui/toast", () => ({
  toast: { add: mocks.toast },
}));

function renderPage() {
  return render(
    <QueryClientProvider client={queryClient}>
      <FoodsPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  queryClient.clear();
  mocks.toast.mockClear();
  mocks.merge.mockClear();
  mocks.deleteFood.mockClear();
  mocks.update.mockClear();
  mocks.list.mockClear();
  mocks.store.f1 = "Tomato";
  mocks.store.removed.clear();
  mocks.user.role = "user";
});

afterEach(() => {
  queryClient.clear();
});

// ---------------------------------------------------------------------------
// Page wiring (acceptance: rename persists + reverts on error, admin-only
// merge, preview count reaches the dialog, server-side facets).
// ---------------------------------------------------------------------------

describe("FoodsPage", () => {
  it("keeps the rem column widths below the default 20 minSize", async () => {
    renderPage();
    await screen.findByText("Tomato");

    // 7rem would clamp to TanStack's default minSize (20) if column sizing
    // or the defaultColumn override stopped applying.
    // Inline style, not computed: jsdom resolves rem to px.
    expect(
      screen.getByRole("columnheader", { name: "Language" }).style.width,
    ).toBe("7rem");
  });

  it("shows no merge surface for a non-admin user", async () => {
    renderPage();
    await screen.findByText("Tomato");

    // No selection column, no merge bar, no merge item in the row menu.
    expect(screen.queryAllByRole("checkbox", { name: /Select/ })).toHaveLength(
      0,
    );
    expect(screen.queryByText(/Two foods selected/)).not.toBeInTheDocument();

    const menu = screen.getByRole("button", { name: /Actions for Tomato/ });
    await userEvent.click(menu);
    await waitFor(() =>
      expect(
        screen.getByRole("menuitem", { name: "Details" }),
      ).toBeInTheDocument(),
    );
    expect(screen.queryByText(/Merge into/)).not.toBeInTheDocument();
  });

  it("deletes an unused food through the admin confirmation flow", async () => {
    mocks.user.role = "admin";
    renderPage();
    await screen.findByText("Salt");

    await userEvent.click(
      screen.getByRole("button", { name: /Actions for Salt/ }),
    );
    await userEvent.click(await screen.findByText("Delete food"));
    expect(
      await screen.findByText(/This permanently deletes “Salt”/),
    ).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /Delete food/ }));
    await waitFor(() =>
      expect(mocks.deleteFood).toHaveBeenCalledWith(
        { id: "f3" },
        expect.anything(),
      ),
    );
    await waitFor(() =>
      expect(screen.queryByText("Salt")).not.toBeInTheDocument(),
    );
    expect(mocks.toast).toHaveBeenCalledWith({
      type: "success",
      title: "Deleted “Salt”",
    });
  });

  it("walks the admin merge flow: two selected -> preview counts -> confirm", async () => {
    mocks.user.role = "admin";
    mocks.merge.mockResolvedValue({
      id: "f1",
      displayName: "Tomato",
      language: "en",
      dataState: "complete",
      createdAt: new Date("2026-01-01T00:00:00Z"),
      aliases: [],
      usageCount: 2,
    });
    renderPage();
    await screen.findByText("Tomato");

    // Re-query between clicks: selecting re-renders the table and a
    // captured node may be replaced. (No select-all checkbox — merge is
    // binary, selection is capped at two.)
    await userEvent.click(
      screen.getAllByRole("checkbox", { name: /Select/ })[1]!,
    ); // Onion -> first selected (loser)
    await userEvent.click(
      screen.getAllByRole("checkbox", { name: /Select/ })[2]!,
    ); // Salt -> second selected (winner)
    expect(screen.getByText(/Two foods selected/)).toBeInTheDocument();
    expect(
      screen.getByText(/“Onion” will be merged into “Salt”/),
    ).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /Review merge/ }));

    // The mergePreview payload drives the dialog copy (acceptance).
    expect(
      await screen.findByText(/3 ingredient lines will be repointed/),
    ).toBeInTheDocument();
    expect(screen.getByText("sól kuchenna")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /Merge foods/ }));

    await waitFor(() =>
      expect(mocks.merge).toHaveBeenCalledWith(
        { id: "f2", intoFoodId: "f3" },
        expect.anything(),
      ),
    );
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledTimes(1));
    expect(mocks.toast.mock.calls[0]?.[0]).toMatchObject({
      type: "success",
      title: "Merged into “Tomato”",
    });
    // Dialog closed, selection cleared.
    await waitFor(() =>
      expect(screen.queryByText(/Two foods selected/)).not.toBeInTheDocument(),
    );
  });

  it("refetches when the name facet changes (server-side filter)", async () => {
    renderPage();
    await screen.findByText("Tomato");
    expect(mocks.list).toHaveBeenCalledTimes(1);

    await userEvent.type(screen.getByPlaceholderText("Filter by name…"), "tom");
    // Debounced (300ms), then a new query key fetches a fresh page.
    await waitFor(
      () => expect(mocks.list.mock.calls.length).toBeGreaterThan(1),
      { timeout: 2000 },
    );
  });

  it("refetches when the unused facet toggles", async () => {
    renderPage();
    await screen.findByText("Tomato");
    expect(mocks.list).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByText("Unused only"));
    await waitFor(
      () => expect(mocks.list.mock.calls.length).toBeGreaterThan(1),
      { timeout: 2000 },
    );
  });

  it("prunes selection when a facet changes the row universe", async () => {
    mocks.user.role = "admin";
    renderPage();
    await screen.findByText("Tomato");

    const checkboxes = screen.getAllByRole("checkbox", { name: /Select/ });
    await userEvent.click(checkboxes[0]!);
    // Re-query: selecting re-renders the table and replaces captured nodes.
    await userEvent.click(
      screen.getAllByRole("checkbox", { name: /Select/ })[1]!,
    );
    expect(screen.getByText(/Two foods selected/)).toBeInTheDocument();

    // A facet change swaps the query key; ghost selection must not linger.
    await userEvent.click(screen.getByText("Unused only"));
    await waitFor(() =>
      expect(screen.queryByText(/Two foods selected/)).not.toBeInTheDocument(),
    );
  });

  it("queries the usage list by the resolved food id (redirects)", async () => {
    renderPage();
    await screen.findByText("Tomato");

    await userEvent.click(
      screen.getByRole("button", { name: /Actions for Tomato/ }),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("menuitem", { name: "Details" }),
      ).toBeInTheDocument(),
    );
    await userEvent.click(screen.getByRole("menuitem", { name: "Details" }));

    // foods.byId resolves the merged-away id to the winner; the usage list
    // must follow the RESOLVED id, not the stale requested one (raz.26
    // review). The mocked queryFn receives the react-query context; the
    // input lives in the query key.
    await waitFor(() =>
      expect(
        mocks.usage.mock.calls.some((call) => {
          const first = (call as unknown as [{ queryKey?: unknown[] }])[0];
          const input = first?.queryKey?.[2] as { id?: string } | undefined;
          return input?.id === "f1-resolved";
        }),
      ).toBe(true),
    );
  });
});

// ---------------------------------------------------------------------------
// Table component (columns, inline rename mechanics, admin gating).
// ---------------------------------------------------------------------------

function food(id: string, overrides: Partial<FoodRow> = {}): FoodRow {
  return {
    id,
    displayName: "Food",
    language: "en",
    dataState: "complete",
    usageCount: 1,
    hasNutrition: true,
    ...overrides,
  };
}

function renderTable(props: Partial<Parameters<typeof FoodsTable>[0]> = {}) {
  const defaults: Parameters<typeof FoodsTable>[0] = {
    rows: [],
    isAdmin: false,
    selection: {},
    onSelectionChange: vi.fn(),
    mergingSourceId: null,
    onPickMergeTarget: vi.fn(),
    renameTargetId: null,
    onRenameStart: vi.fn(),
    onRenameCancel: vi.fn(),
    onRenameCommit: vi.fn(),
    onOpenDetail: vi.fn(),
    onMergeInto: vi.fn(),
    onDelete: vi.fn(),
  };
  return render(<FoodsTable {...defaults} {...props} />);
}

describe("FoodsTable", () => {
  it("renders the display name column with names only — never aliases", () => {
    const tomato = food("f1", { displayName: "Tomato", language: "pl" });
    renderTable({ rows: [tomato] });

    // The name column is the display name; the alias ("pomidor malinowy")
    // has no place in this table (it lives in the drawer only).
    expect(screen.getByText("Tomato")).toBeInTheDocument();
    expect(screen.queryByText("pomidor malinowy")).not.toBeInTheDocument();
    // Language renders as a code.
    expect(screen.getByText("pl")).toBeInTheDocument();
  });

  it("commits an inline rename on Enter with the trimmed value", async () => {
    const onRenameCommit = vi.fn();
    renderTable({
      rows: [food("f1", { displayName: "Tomato" })],
      renameTargetId: "f1",
      onRenameCommit,
    });

    const input = screen.getByRole("textbox", { name: /Rename Tomato/ });
    fireEvent.change(input, { target: { value: "  Pomidor  " } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(onRenameCommit).toHaveBeenCalledWith("f1", "Pomidor");
  });

  it("cancels an inline rename on Escape without committing", async () => {
    const onRenameCommit = vi.fn();
    const onRenameCancel = vi.fn();
    renderTable({
      rows: [food("f1", { displayName: "Tomato" })],
      renameTargetId: "f1",
      onRenameCommit,
      onRenameCancel,
    });

    const input = screen.getByRole("textbox", { name: /Rename Tomato/ });
    fireEvent.change(input, { target: { value: "Pomidor" } });
    fireEvent.keyDown(input, { key: "Escape" });

    expect(onRenameCommit).not.toHaveBeenCalled();
    expect(onRenameCancel).toHaveBeenCalledTimes(1);
  });

  it("gates selection and the merge action behind admin", async () => {
    const onMergeInto = vi.fn();
    renderTable({
      rows: [food("f1", { displayName: "Tomato" })],
      isAdmin: true,
      onMergeInto,
    });

    // One row -> exactly one row checkbox (no select-all: merge is binary
    // and selection is capped at two — raz.26 review).
    expect(screen.getAllByRole("checkbox", { name: /Select/ })).toHaveLength(1);
    await userEvent.click(screen.getByRole("button", { name: /Actions for/ }));
    await waitFor(() =>
      expect(screen.getByText(/Merge into/)).toBeInTheDocument(),
    );
    await userEvent.click(screen.getByText(/Merge into/));
    expect(onMergeInto).toHaveBeenCalledWith("f1");
  });

  it("shows delete only for an admin's unused row", async () => {
    const onDelete = vi.fn();
    renderTable({
      rows: [food("f1", { displayName: "Salt", usageCount: 0 })],
      isAdmin: true,
      onDelete,
    });

    await userEvent.click(screen.getByRole("button", { name: /Actions for/ }));
    await userEvent.click(await screen.findByText("Delete food"));
    expect(onDelete).toHaveBeenCalledWith("f1");
  });

  it("pick-target mode turns other rows into targets", async () => {
    const onPickMergeTarget = vi.fn();
    renderTable({
      rows: [
        food("f1", { displayName: "Tomato", language: "en" }),
        food("f2", { displayName: "Onion", language: "pl" }),
      ],
      isAdmin: true,
      mergingSourceId: "f1",
      onPickMergeTarget,
    });

    // Clicking the second row's plain cell (language code) picks it as the
    // merge target; interactive cells (rename button, menus) stay theirs.
    await userEvent.click(screen.getByText("pl"));
    expect(onPickMergeTarget).toHaveBeenCalledWith("f2");
    // The source row itself is not a target.
    await userEvent.click(screen.getByText("en"));
    expect(onPickMergeTarget).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// Merge confirm dialog (preview accuracy, destructive gating).
// ---------------------------------------------------------------------------

function renderMergeDialog(
  props: Partial<Parameters<typeof MergeConfirmDialog>[0]> = {},
) {
  const defaults: Parameters<typeof MergeConfirmDialog>[0] = {
    open: true,
    winnerName: "Tomato",
    loserName: "Salt",
    preview: null,
    isFetching: false,
    hasError: false,
    isConfirming: false,
    onConfirm: vi.fn(),
    onCancel: vi.fn(),
  };
  return render(<MergeConfirmDialog {...defaults} {...props} />);
}

describe("MergeConfirmDialog", () => {
  it("states the preview facts: repointed lines, aliases, deletion", () => {
    renderMergeDialog({
      preview: {
        winner: { id: "f1", displayName: "Tomato", language: "en" },
        loser: { id: "f3", displayName: "Salt", language: "pl" },
        affectedLines: 14,
        aliasesToCreate: ["sól kuchenna", "salt"],
      },
    });

    expect(
      screen.getByText(/14 ingredient lines will be repointed to “Tomato”/),
    ).toBeInTheDocument();
    expect(screen.getByText("sól kuchenna")).toBeInTheDocument();
    expect(screen.getByText("salt")).toBeInTheDocument();
    expect(screen.getByText(/“Salt” will be deleted/)).toBeInTheDocument();
  });

  it("disables confirm until the preview resolves and reports refusals", () => {
    const onConfirm = vi.fn();
    const { rerender } = renderMergeDialog({ onConfirm });
    expect(screen.getByRole("button", { name: /Merge foods/ })).toBeDisabled();

    rerender(
      <MergeConfirmDialog
        open
        winnerName="Tomato"
        loserName="Salt"
        preview={null}
        isFetching={false}
        hasError
        isConfirming={false}
        onConfirm={onConfirm}
        onCancel={() => {}}
      />,
    );
    expect(screen.getByText(/cannot be previewed/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Merge foods/ })).toBeDisabled();
  });

  it("fires onConfirm from the destructive action", async () => {
    const onConfirm = vi.fn();
    renderMergeDialog({
      onConfirm,
      preview: {
        winner: { id: "f1", displayName: "Tomato", language: "en" },
        loser: { id: "f3", displayName: "Salt", language: "pl" },
        affectedLines: 1,
        aliasesToCreate: [],
      },
    });

    await userEvent.click(screen.getByRole("button", { name: /Merge foods/ }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// Detail drawer + empty states.
// ---------------------------------------------------------------------------

describe("FoodDrawer and empty states", () => {
  it("shows aliases and usage in the drawer (the only surface aliases get)", () => {
    render(
      <FoodDrawer
        open
        food={{
          id: "f1",
          displayName: "Tomato",
          language: "en",
          dataState: "partial",
          createdAt: "2026-01-01T00:00:00Z",
          aliases: ["pomidor malinowy"],
          usageCount: 1,
        }}
        usage={[
          {
            id: "r1",
            title: "Tomato soup",
            language: "en",
            state: "reviewed",
            createdAt: "2026-01-02T00:00:00Z",
          },
        ]}
        usageHasMore={false}
        isFetchingUsage={false}
        onLoadMoreUsage={() => {}}
        onOpenRecipe={() => {}}
        onClose={() => {}}
      />,
    );

    expect(screen.getByText("pomidor malinowy")).toBeInTheDocument();
    expect(screen.getByText("Tomato soup")).toBeInTheDocument();
    expect(screen.getByText(/Used in 1 recipe/)).toBeInTheDocument();
  });

  it("renders the two distinct empty states", () => {
    const { unmount } = render(<FoodsEmptyState />);
    expect(screen.getByText("The pantry is bare")).toBeInTheDocument();
    unmount();

    render(<FoodsFilterEmptyState />);
    expect(screen.getByText("No foods match your filters")).toBeInTheDocument();
  });
});
