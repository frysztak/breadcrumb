import * as React from "react";
import {
  skipToken,
  useInfiniteQuery,
  useMutation,
  useQuery,
  type InfiniteData,
} from "@tanstack/react-query";
import type { RowSelectionState, OnChangeFn } from "@tanstack/react-table";
import { useTranslation } from "react-i18next";
import { useRouter } from "@tanstack/react-router";
import { ArrowRightLeft, LoaderCircle, Trash2 } from "lucide-react";
import type { inferOutput } from "@trpc/tanstack-react-query";

import { useAuth } from "@/features/auth/use-auth";
import { api } from "@/trpc/client";
import { queryClient } from "@/shared/lib/query-client";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/shared/components/ui/alert-dialog";
import { Button } from "@/shared/components/ui/button";
import { Input } from "@/shared/components/ui/input";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@/shared/components/ui/toggle-group";
import { toast } from "@/shared/components/ui/toast";
import {
  FoodsEmptyState,
  FoodsFilterEmptyState,
  FoodsTable,
  FoodsTableFooter,
  FoodsTableSkeleton,
  type FoodRow,
} from "./foods-table";
import { FoodDrawer } from "./food-drawer";
import { MergeConfirmDialog } from "./merge-dialog";

type FoodsListOutput = inferOutput<typeof api.foods.list>;
type FoodStateFacet = "complete" | "partial" | "missing";

/** Debounced input value — the name filter runs server-side (foods.list q),
 * so keystrokes must not fire a request each. Mirrors the picker's helper
 * (ingredient-row-editor). */
function useDebouncedValue(value: string, delay: number): string {
  const [debounced, setDebounced] = React.useState(value);
  React.useEffect(() => {
    const timeout = window.setTimeout(() => setDebounced(value), delay);
    return () => window.clearTimeout(timeout);
  }, [delay, value]);
  return debounced;
}

/** Optimistic rename patch over the infinite list cache: every page, every
 * item with the id, displayName replaced. */
function patchFoodName(
  data: InfiniteData<FoodsListOutput> | undefined,
  id: string,
  displayName: string,
): InfiniteData<FoodsListOutput> | undefined {
  if (data === undefined) return data;
  return {
    ...data,
    pages: data.pages.map((page) => ({
      ...page,
      items: page.items.map((item) =>
        item.id === id ? { ...item, displayName } : item,
      ),
    })),
  };
}

/**
 * The food database page (breadcrumb-raz.26, UI_DESIGN §9.3) — the wiring
 * half. Owns: foods.list cursor pagination via useInfiniteQuery, the
 * data_state / unused / name facets (all server-side), the inline rename
 * (optimistic, revert + toast on error), the admin-only merge flow
 * (selection or "merge into…" pick mode → mergePreview → destructive
 * confirm → foods.merge → invalidation), the admin-only unused-food delete flow,
 * and the detail drawer
 * (foods.byId + foods.usage). The table/dialog/drawer components below own
 * presentation.
 */
export function FoodsPage() {
  const { t } = useTranslation();
  const router = useRouter();
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";

  // --- facets (all server-side filters; a change swaps the query key) ---
  const [nameQuery, setNameQuery] = React.useState("");
  const debouncedName = useDebouncedValue(nameQuery, 300);
  const [stateFacet, setStateFacet] = React.useState<FoodStateFacet | null>(
    null,
  );
  const [unusedOnly, setUnusedOnly] = React.useState(false);
  const filterActive =
    debouncedName.trim() !== "" || stateFacet !== null || unusedOnly;

  const foods = useInfiniteQuery(
    api.foods.list.infiniteQueryOptions(
      {
        limit: 25,
        q: debouncedName.trim() === "" ? undefined : debouncedName.trim(),
        state: stateFacet ?? undefined,
        unused: unusedOnly || undefined,
      },
      { getNextPageParam: (lastPage) => lastPage.nextCursor },
    ),
  );

  // A facet change swaps the query key and with it the row universe: any
  // selection/pick-mode/rename target that referred to rows in the old
  // result must not linger — ghost ids would silently occupy the two
  // selection slots (raz.26 review).
  const filterKey = `${debouncedName.trim()}|${stateFacet ?? ""}|${unusedOnly}`;
  const prevFilterKeyRef = React.useRef(filterKey);
  React.useEffect(() => {
    if (prevFilterKeyRef.current === filterKey) return;
    prevFilterKeyRef.current = filterKey;
    setSelection({});
    setMergingSourceId(null);
    setRenameTargetId(null);
  }, [filterKey]);

  const rows: FoodRow[] = React.useMemo(
    () => foods.data?.pages.flatMap((page) => page.items) ?? [],
    [foods.data],
  );
  const loadedCount = rows.length;

  // --- selection (admin-only merge path), capped at two rows ---
  const [selection, setSelection] = React.useState<RowSelectionState>({});
  const onSelectionChange = React.useCallback<OnChangeFn<RowSelectionState>>(
    (updater) => {
      setSelection((prev) => {
        const next = typeof updater === "function" ? updater(prev) : updater;
        const ids = Object.keys(next);
        if (ids.length <= 2) return next;
        // Cap at two (merge is binary): keep the first two of the resulting
        // selection — insertion order, so a select-all leaves a stable,
        // visible pair rather than a wall of checked-but-unusable rows.
        const capped: RowSelectionState = {};
        for (const id of ids.slice(0, 2)) capped[id] = true;
        return capped;
      });
    },
    [],
  );

  // --- inline rename (issue item 2) ---
  const [renameTargetId, setRenameTargetId] = React.useState<string | null>(
    null,
  );

  const renameFood = useMutation(
    api.foods.update.mutationOptions({
      onMutate: async ({ id, displayName }) => {
        const filter = api.foods.list.infiniteQueryFilter({});
        await queryClient.cancelQueries(filter);
        // Remember the current name so the error path can undo precisely —
        // a refetch would also do, but the rollback is cheaper and instant.
        let prevName: string | undefined;
        for (const [, data] of queryClient.getQueriesData<
          InfiniteData<FoodsListOutput>
        >(filter)) {
          if (data === undefined) continue;
          for (const page of data.pages) {
            const hit = page.items.find((item) => item.id === id);
            if (hit !== undefined) {
              prevName = hit.displayName;
              break;
            }
          }
          if (prevName !== undefined) break;
        }
        queryClient.setQueriesData(filter, (old) =>
          patchFoodName(
            old as InfiniteData<FoodsListOutput> | undefined,
            id,
            displayName,
          ),
        );
        return { prevName };
      },
      onError: (_error, vars, context) => {
        if (context?.prevName !== undefined) {
          // Revert to the exact previous value.
          queryClient.setQueriesData(
            api.foods.list.infiniteQueryFilter({}),
            (old) =>
              patchFoodName(
                old as InfiniteData<FoodsListOutput> | undefined,
                vars.id,
                context.prevName as string,
              ),
          );
        } else {
          // The row was never in the cache (filtered out): honest refetch.
          void queryClient.invalidateQueries(
            api.foods.list.infiniteQueryFilter({}),
          );
        }
        toast.add({ type: "error", title: t("foods:renameFailed") });
      },
      onSuccess: () => {
        // Recipes referencing the food render its name (invariant columns);
        // any open recipe query must see the rename (acceptance: "persists
        // and shows in recipes that reference it").
        void queryClient.invalidateQueries(api.foods.pathFilter());
        void queryClient.invalidateQueries(api.recipes.pathFilter());
      },
    }),
  );

  const commitRename = (id: string, value: string) => {
    setRenameTargetId(null);
    renameFood.mutate({ id, displayName: value });
  };

  // --- merge flow (issue item 3, admin-only) ---
  const [mergingSourceId, setMergingSourceId] = React.useState<string | null>(
    null,
  );
  const [mergePair, setMergePair] = React.useState<{
    loserId: string;
    winnerId: string;
  } | null>(null);

  // Selection-driven pair: first selected is the loser, second the winner.
  // (Direction is swappable in the bar; the ids below only seed the order.)
  const selectedIds = Object.keys(selection);
  const rowsById = React.useMemo(
    () => new Map(rows.map((row) => [row.id, row])),
    [rows],
  );
  const selectedRows = selectedIds
    .map((id) => rowsById.get(id))
    .filter((row): row is FoodRow => row !== undefined);

  const preview = useQuery({
    ...api.foods.mergePreview.queryOptions(
      mergePair === null
        ? skipToken
        : { id: mergePair.loserId, intoFoodId: mergePair.winnerId },
    ),
  });

  const mergeFoods = useMutation(
    api.foods.merge.mutationOptions({
      onSuccess: (merged) => {
        toast.add({
          type: "success",
          title: t("foods:mergeSuccess", { name: merged.displayName }),
        });
        setMergePair(null);
        setMergingSourceId(null);
        setSelection({});
        // The merge repoints ingredient lines across recipes: every open
        // recipe query plus the foods list/detail must refetch.
        void queryClient.invalidateQueries(api.foods.pathFilter());
        void queryClient.invalidateQueries(api.recipes.pathFilter());
      },
      onError: () => {
        toast.add({ type: "error", title: t("foods:mergeFailed") });
        // The preview may now be stale (rows changed under us).
        void queryClient.invalidateQueries(api.foods.pathFilter());
      },
    }),
  );

  // --- delete flow (admin-only, unused foods only) ---
  const [deleteTarget, setDeleteTarget] = React.useState<FoodRow | null>(null);
  const deleteFood = useMutation(api.foods.delete.mutationOptions());
  const confirmDelete = async () => {
    const target = deleteTarget;
    if (target === null || deleteFood.isPending) return;
    try {
      await deleteFood.mutateAsync({ id: target.id });
      setDeleteTarget(null);
      toast.add({
        type: "success",
        title: t("foods:deleteSuccess", { name: target.displayName }),
      });
      await queryClient.invalidateQueries(api.foods.pathFilter());
    } catch {
      toast.add({ type: "error", title: t("foods:deleteFailed") });
      // Keep the confirmation open so a transient failure is visible and
      // cannot be mistaken for a successful deletion.
    }
  };

  const mergeWinnerName =
    mergePair === null
      ? ""
      : (rowsById.get(mergePair.winnerId)?.displayName ?? "");
  const mergeLoserName =
    mergePair === null
      ? ""
      : (rowsById.get(mergePair.loserId)?.displayName ?? "");

  // --- detail drawer (issue item 4) ---
  const [detailId, setDetailId] = React.useState<string | null>(null);

  const detail = useQuery({
    ...api.foods.byId.queryOptions(
      detailId === null ? skipToken : { id: detailId },
    ),
  });

  // foods.byId follows food_redirects (the provisional id may have been
  // merged away), so the usage list must be queried by the RESOLVED winner
  // id — the stale detailId would return an empty/failed usage page for the
  // same drawer (raz.26 review).
  const usageFoodId = detail.data?.id ?? detailId;
  const usage = useInfiniteQuery(
    api.foods.usage.infiniteQueryOptions(
      usageFoodId === null ? skipToken : { id: usageFoodId, limit: 25 },
      { getNextPageParam: (lastPage) => lastPage.nextCursor },
    ),
  );

  const usageItems: inferOutput<typeof api.foods.usage>["items"][number][] =
    React.useMemo(
      () => usage.data?.pages.flatMap((page) => page.items) ?? [],
      [usage.data],
    );

  // --- infinite scroll: a sentinel near the page end fetches the next page.
  // Disabled while a name filter is active (the filter UI shows an explicit
  // "load more" instead) and when IntersectionObserver is unavailable
  // (jsdom / ancient browsers) — the footer falls back to the button.
  // Fetch-state is read through a ref INSIDE the observer callback: putting
  // isFetchingNextPage in the effect deps would tear down and re-create the
  // observer on an already-intersecting sentinel mid-fetch, firing the
  // callback again and stacking duplicate requests (raz.26 review).
  const hasIntersectionObserver =
    typeof window !== "undefined" && "IntersectionObserver" in window;
  const autoFetchDisabled = filterActive || !hasIntersectionObserver;
  const hasRows = loadedCount > 0;
  const sentinelRef = React.useRef<HTMLDivElement | null>(null);
  const fetchStateRef = React.useRef({
    hasNextPage: foods.hasNextPage,
    isFetchingNextPage: foods.isFetchingNextPage,
  });
  fetchStateRef.current = {
    hasNextPage: foods.hasNextPage,
    isFetchingNextPage: foods.isFetchingNextPage,
  };
  const fetchMoreRef = React.useRef(foods.fetchNextPage);
  fetchMoreRef.current = foods.fetchNextPage;

  React.useEffect(() => {
    const el = sentinelRef.current;
    if (el === null || autoFetchDisabled) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const state = fetchStateRef.current;
        if (!state.hasNextPage || state.isFetchingNextPage) return;
        if (entries.some((entry) => entry.isIntersecting)) {
          void fetchMoreRef.current();
        }
      },
      { rootMargin: "800px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [autoFetchDisabled, hasRows]);

  return (
    <div className="flex min-h-0 flex-col">
      <header className="mx-auto w-full max-w-(--content-max) px-6 pt-8 pb-5">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-3xl font-medium tracking-tight text-foreground">
              {t("foods:title")}
            </h1>
            {!foods.isLoading && loadedCount > 0 ? (
              <p className="mt-1 text-sm text-muted-foreground">
                {t("foods:summary", { count: loadedCount })}
              </p>
            ) : null}
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-3">
          <div className="relative w-72">
            <Input
              value={nameQuery}
              onChange={(event) => setNameQuery(event.target.value)}
              placeholder={t("foods:filterPlaceholder")}
              aria-label={t("foods:filterPlaceholder")}
              className="pr-9"
              data-name-filter
            />
            <span className="pointer-events-none absolute inset-y-0 right-2.5 flex items-center">
              <kbd className="rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px] leading-none text-muted-foreground">
                /
              </kbd>
            </span>
          </div>

          <ToggleGroup
            variant="outline"
            size="sm"
            value={stateFacet === null ? ["all"] : [stateFacet]}
            onValueChange={(values) => {
              const next = values[0] as FoodStateFacet | "all" | undefined;
              setStateFacet(next === undefined || next === "all" ? null : next);
            }}
          >
            <ToggleGroupItem value="all">{t("foods:stateAll")}</ToggleGroupItem>
            <ToggleGroupItem value="complete">
              {t("foods:stateComplete")}
            </ToggleGroupItem>
            <ToggleGroupItem value="partial">
              {t("foods:statePartial")}
            </ToggleGroupItem>
            <ToggleGroupItem value="missing">
              {t("foods:stateMissing")}
            </ToggleGroupItem>
          </ToggleGroup>

          <label className="flex items-center gap-2 text-sm text-muted-foreground">
            <input
              type="checkbox"
              checked={unusedOnly}
              onChange={(event) => setUnusedOnly(event.target.checked)}
              className="size-4 accent-primary"
              data-unused-filter
            />
            {t("foods:unusedOnly")}
          </label>
        </div>

        {mergingSourceId !== null ? (
          <div
            data-pick-target-banner
            className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm"
          >
            <span>
              {t("foods:pickTarget.title", {
                name:
                  rowsById.get(mergingSourceId)?.displayName ?? mergingSourceId,
              })}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setMergingSourceId(null)}
            >
              {t("foods:pickTarget.cancel")}
            </Button>
          </div>
        ) : null}

        {isAdmin && selectedRows.length === 2 ? (
          <div
            data-merge-bar
            className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm"
          >
            <span className="flex items-center gap-2">
              <span className="text-muted-foreground">
                {t("foods:selection.barLabel")}
              </span>
              <span className="font-medium">
                {t("foods:selection.summary", {
                  loser: selectedRows[0]?.displayName,
                  winner: selectedRows[1]?.displayName,
                })}
              </span>
            </span>
            <span className="flex items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={t("foods:selection.swap")}
                title={t("foods:selection.swap")}
                onClick={() => {
                  const first = selectedRows[0];
                  const second = selectedRows[1];
                  if (first === undefined || second === undefined) return;
                  setSelection({
                    [second.id]: true,
                    [first.id]: true,
                  });
                }}
              >
                <ArrowRightLeft />
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  const first = selectedRows[0];
                  const second = selectedRows[1];
                  if (first === undefined || second === undefined) return;
                  setMergePair({
                    loserId: first.id,
                    winnerId: second.id,
                  });
                }}
              >
                {t("foods:selection.review")}
              </Button>
            </span>
          </div>
        ) : null}
      </header>

      <div className="mx-auto w-full max-w-(--content-max) px-6 pb-10">
        {foods.isLoading ? <FoodsTableSkeleton /> : null}
        {!foods.isLoading && loadedCount === 0 && !filterActive ? (
          <FoodsEmptyState />
        ) : null}
        {!foods.isLoading && loadedCount === 0 && filterActive ? (
          <FoodsFilterEmptyState />
        ) : null}
        {!foods.isLoading && loadedCount > 0 ? (
          <>
            <FoodsTable
              rows={rows}
              isLoading={foods.isLoading}
              loadedCount={loadedCount}
              isAdmin={isAdmin === true}
              selection={selection}
              onSelectionChange={onSelectionChange}
              mergingSourceId={mergingSourceId}
              onPickMergeTarget={(targetId) => {
                if (mergingSourceId === null) return;
                setMergePair({
                  loserId: mergingSourceId,
                  winnerId: targetId,
                });
                setMergingSourceId(null);
              }}
              onCancelPickMergeTarget={() => setMergingSourceId(null)}
              renameTargetId={renameTargetId}
              onRenameStart={setRenameTargetId}
              onRenameCancel={() => setRenameTargetId(null)}
              onRenameCommit={commitRename}
              onOpenDetail={setDetailId}
              onMergeInto={(id) => {
                // One flow at a time: pick mode supersedes selection.
                setSelection({});
                setMergingSourceId(id);
              }}
              onDelete={(id) => {
                const row = rowsById.get(id);
                if (row !== undefined) setDeleteTarget(row);
              }}
            />
            <FoodsTableFooter
              hasMore={foods.hasNextPage === true}
              isFetchingMore={foods.isFetchingNextPage}
              filterActive={autoFetchDisabled}
              onLoadMore={() => void foods.fetchNextPage()}
            />
            {/* The sentinel the IntersectionObserver watches. */}
            <div ref={sentinelRef} className="h-px" aria-hidden />
          </>
        ) : null}
      </div>

      <MergeConfirmDialog
        open={mergePair !== null}
        winnerName={mergeWinnerName}
        loserName={mergeLoserName}
        preview={preview.data}
        isFetching={mergePair !== null && preview.isLoading}
        hasError={mergePair !== null && preview.isError}
        isConfirming={mergeFoods.isPending}
        onConfirm={() => {
          if (mergePair === null) return;
          mergeFoods.mutate({
            id: mergePair.loserId,
            intoFoodId: mergePair.winnerId,
          });
        }}
        onCancel={() => setMergePair(null)}
      />

      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && !deleteFood.isPending) setDeleteTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("foods:deleteDialog.title")}</AlertDialogTitle>
            <AlertDialogDescription>
              {deleteTarget === null
                ? null
                : t("foods:deleteDialog.description", {
                    name: deleteTarget.displayName,
                  })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleteFood.isPending}>
              {t("foods:deleteDialog.cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={deleteFood.isPending}
              onClick={() => void confirmDelete()}
            >
              {deleteFood.isPending ? (
                <LoaderCircle
                  data-icon="inline-start"
                  className="animate-spin"
                />
              ) : (
                <Trash2 data-icon="inline-start" />
              )}
              {deleteFood.isPending
                ? t("foods:deleteDialog.confirming")
                : t("foods:deleteDialog.confirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <FoodDrawer
        open={detailId !== null}
        food={detail.data}
        usage={usageItems}
        usageHasMore={usage.hasNextPage === true}
        isFetchingUsage={
          usage.isFetchingNextPage || (detailId !== null && usage.isLoading)
        }
        onLoadMoreUsage={() => void usage.fetchNextPage()}
        onOpenRecipe={(recipeId) =>
          void router.navigate({
            to: "/recipes/$recipeId",
            params: { recipeId },
          })
        }
        onClose={() => {
          setDetailId(null);
        }}
      />
    </div>
  );
}
