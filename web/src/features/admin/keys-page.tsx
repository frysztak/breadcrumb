import * as React from "react";
import { useInfiniteQuery, useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { api } from "@/trpc/client";
import { queryClient } from "@/shared/lib/query-client";
import { useDebouncedValue } from "@/shared/hooks/use-debounced-value";
import { PaginationFooter } from "@/shared/components/pagination-footer";
import { QueryErrorState } from "@/shared/components/query-error-state";
import { Input } from "@/shared/components/ui/input";
import { Skeleton } from "@/shared/components/ui/skeleton";
import { toast } from "@/shared/components/ui/toast";

import type { AdminToken } from "./admin-utils";
import { KeysList } from "./keys-list";
import { RevokeKeyDialog } from "./user-dialogs";

export function KeysPage() {
  const { t } = useTranslation();
  const [search, setSearch] = React.useState("");
  const debouncedSearch = useDebouncedValue(search, 300);
  const tokens = useInfiniteQuery(
    api.admin.tokens.list.infiniteQueryOptions(
      {
        q: debouncedSearch.trim() === "" ? undefined : debouncedSearch.trim(),
        limit: 50,
      },
      { getNextPageParam: (lastPage) => lastPage.nextCursor },
    ),
  );
  const rows = tokens.data?.pages.flatMap((page) => page.items) ?? [];
  const revoke = useMutation(api.admin.tokens.revoke.mutationOptions());
  const [candidate, setCandidate] = React.useState<AdminToken | null>(null);

  const confirmRevoke = async () => {
    if (candidate === null || revoke.isPending) return;
    try {
      await revoke.mutateAsync({ id: candidate.id });
      setCandidate(null);
      toast.add({ type: "success", title: t("admin:keys.success.revoked") });
      await queryClient.invalidateQueries(api.admin.tokens.pathFilter());
    } catch {
      toast.add({ type: "error", title: t("admin:errors.generic") });
    }
  };

  return (
    <>
      <title>{t("admin:keys.title")}</title>
      <div className="mx-auto flex w-full max-w-(--content-max) flex-col gap-5 px-4 pt-7 pb-10 md:px-6">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-3xl font-medium tracking-tight text-foreground">
              {t("admin:keys.title")}
            </h1>
            <p className="mt-1 max-w-[60ch] text-sm text-muted-foreground">
              {t("admin:keys.description")}
            </p>
            {!tokens.isLoading ? (
              <p className="mt-1 text-xs text-muted-foreground">
                {t("admin:keys.summary", { count: rows.length })}
              </p>
            ) : null}
          </div>
        </header>
        <div className="w-full max-w-md">
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t("admin:keys.searchPlaceholder")}
            aria-label={t("admin:keys.searchPlaceholder")}
          />
        </div>
        {tokens.isError ? (
          <QueryErrorState onRetry={() => tokens.refetch()} />
        ) : null}
        {!tokens.isError && tokens.isLoading ? <KeysSkeleton /> : null}
        {!tokens.isError && !tokens.isLoading ? (
          <KeysList
            tokens={rows}
            filtered={debouncedSearch.trim() !== ""}
            onRevoke={setCandidate}
          />
        ) : null}
        <PaginationFooter
          hasMore={tokens.hasNextPage === true}
          isFetchingMore={tokens.isFetchingNextPage}
          filterActive
          onLoadMore={() => void tokens.fetchNextPage()}
          labels={{
            fetchingMore: t("admin:keys.fetchingMore"),
            loadMore: t("admin:keys.loadMore"),
          }}
        />
      </div>
      <RevokeKeyDialog
        token={candidate}
        open={candidate !== null}
        isPending={revoke.isPending}
        onOpenChange={(open) => {
          if (!open && !revoke.isPending) setCandidate(null);
        }}
        onConfirm={() => void confirmRevoke()}
      />
    </>
  );
}

function KeysSkeleton() {
  return (
    <div
      role="status"
      className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3"
    >
      {Array.from({ length: 6 }, (_, index) => (
        <div
          key={index}
          className="flex items-center gap-4 border-b border-border py-3 last:border-0"
        >
          <Skeleton className="size-4" />
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-4 w-32" />
          <Skeleton className="ml-auto h-4 w-24" />
        </div>
      ))}
    </div>
  );
}
