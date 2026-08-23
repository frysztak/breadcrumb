import * as React from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { api } from "@/trpc/client";
import { LibraryGrid, type LibraryCard } from "./library-grid";

/**
 * The library page (breadcrumb-2dn.14) — the wiring half of the grid:
 * recipes.list cursor pagination via useInfiniteQuery, the client-side title
 * filter over the loaded pages (T9: "a controlled input and Array.filter" —
 * NO server search, that is Phase 2), and the draft-only toggle (a SERVER
 * filter: recipes.list takes state, so draft pages paginate server-side).
 *
 * The grid component below owns presentation, virtualisation and keyboard.
 */
export function LibraryPage() {
  const { t } = useTranslation();
  const router = useRouter();
  const [filterQuery, setFilterQuery] = React.useState("");
  const [draftsOnly, setDraftsOnly] = React.useState(false);

  const recipes = useInfiniteQuery(
    api.recipes.list.infiniteQueryOptions(
      {
        limit: 40,
        ...(draftsOnly ? { state: "draft" as const } : {}),
      },
      { getNextPageParam: (lastPage) => lastPage.nextCursor },
    ),
  );

  const loaded = recipes.data?.pages.flatMap((page) => page.items) ?? [];
  const query = filterQuery.trim().toLocaleLowerCase();
  const matches =
    query === ""
      ? loaded
      : loaded.filter((recipe) =>
          recipe.title.toLocaleLowerCase().includes(query),
        );
  const cards: LibraryCard[] = matches.map((recipe) => ({
    id: recipe.id,
    title: recipe.title,
    servings: recipe.servings,
    state: recipe.state,
    mainImageThumbUrl: recipe.mainImageThumbUrl,
  }));

  return (
    <>
      <title>{t("library:title")}</title>
      <LibraryGrid
        cards={cards}
        loadedCount={loaded.length}
        isLoading={recipes.isLoading}
        isError={recipes.isError}
        onRetry={() => recipes.refetch()}
        hasMore={recipes.hasNextPage === true}
        isFetchingMore={recipes.isFetchingNextPage}
        filterQuery={filterQuery}
        onFilterChange={setFilterQuery}
        draftsOnly={draftsOnly}
        onDraftsOnlyChange={setDraftsOnly}
        onOpen={(id) =>
          void router.navigate({
            to: "/recipes/$recipeId",
            params: { recipeId: id },
          })
        }
        onCapture={() => void router.navigate({ to: "/capture" })}
        onLoadMore={() => void recipes.fetchNextPage()}
      />
    </>
  );
}
