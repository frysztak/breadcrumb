import * as React from "react";
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { api } from "@/trpc/client";
import { queryClient } from "@/shared/lib/query-client";
import { PaginationFooter } from "@/shared/components/pagination-footer";
import { QueryErrorState } from "@/shared/components/query-error-state";
import { Button } from "@/shared/components/ui/button";
import { LoaderCircle, RefreshCw } from "lucide-react";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@/shared/components/ui/toggle-group";
import { toast } from "@/shared/components/ui/toast";

import { statusLabelKey, type AdminJobStatus } from "./admin-utils";
import { JobsHealthStrip } from "./jobs-health-strip";
import { JobsTable, JobsTableSkeleton } from "./jobs-table";

const FILTERS: Array<AdminJobStatus | "all"> = [
  "all",
  "queued",
  "running",
  "failed",
  "needs_review",
  "done",
  "duplicate",
];

export function JobsPage() {
  const { t } = useTranslation();
  const router = useRouter();
  const [status, setStatus] = React.useState<AdminJobStatus | undefined>();
  const [selectedIds, setSelectedIds] = React.useState<Set<string>>(
    () => new Set(),
  );

  const health = useQuery(api.admin.jobs.health.queryOptions());
  const jobs = useInfiniteQuery(
    api.admin.jobs.list.infiniteQueryOptions(
      { limit: 25, status },
      { getNextPageParam: (lastPage) => lastPage.nextCursor },
    ),
  );
  const retry = useMutation(api.admin.jobs.retryBulk.mutationOptions());
  const releaseStaleLocks = useMutation(
    api.admin.jobs.releaseStaleLocks.mutationOptions(),
  );

  const rows = jobs.data?.pages.flatMap((page) => page.items) ?? [];
  const selectedFailedIds = rows
    .filter((job) => job.status === "failed" && selectedIds.has(job.id))
    .map((job) => job.id);

  const setFilter = (next: AdminJobStatus | "all") => {
    setStatus(next === "all" ? undefined : next);
    setSelectedIds(new Set());
  };

  const refresh = async () => {
    if (jobs.isRefetching || health.isRefetching) return;
    await Promise.all([jobs.refetch(), health.refetch()]);
  };

  const retryIds = async (ids: string[]) => {
    if (ids.length === 0 || retry.isPending) return;
    try {
      const result = await retry.mutateAsync({ ids });
      if (result.succeeded.length > 0) {
        toast.add({
          type: "success",
          title: t("admin:jobs.retrySuccess", {
            count: result.succeeded.length,
          }),
        });
      }
      if (result.failed.length > 0) {
        toast.add({
          type: "error",
          title: t("admin:jobs.retryFailed", { count: result.failed.length }),
        });
      }
      setSelectedIds(new Set());
      await queryClient.invalidateQueries(api.admin.jobs.pathFilter());
    } catch {
      toast.add({ type: "error", title: t("admin:errors.generic") });
    }
  };

  const release = async () => {
    if (releaseStaleLocks.isPending) return;
    try {
      const result = await releaseStaleLocks.mutateAsync();
      toast.add({
        type: "success",
        title: t("admin:jobs.health.released", { count: result.released }),
      });
      await queryClient.invalidateQueries(api.admin.jobs.pathFilter());
    } catch {
      toast.add({ type: "error", title: t("admin:errors.generic") });
    }
  };

  return (
    <>
      <title>{t("admin:jobs.title")}</title>
      <div className="mx-auto flex w-full max-w-(--content-max) flex-col gap-5 px-4 pt-7 pb-10 md:px-6">
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="font-display text-3xl font-medium tracking-tight text-foreground">
              {t("admin:jobs.title")}
            </h1>
            {!jobs.isLoading ? (
              <p className="mt-1 text-sm text-muted-foreground">
                {t("admin:jobs.summary", { count: rows.length })}
              </p>
            ) : null}
          </div>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={jobs.isRefetching || health.isRefetching}
            onClick={() => void refresh()}
          >
            <RefreshCw
              data-icon="inline-start"
              className={jobs.isRefetching ? "animate-spin" : undefined}
            />
            {t("admin:jobs.refresh")}
          </Button>
        </header>

        <JobsHealthStrip
          health={health.data}
          isLoading={health.isLoading}
          isError={health.isError}
          isReleasing={releaseStaleLocks.isPending}
          onFilter={setFilter}
          onReleaseStaleLocks={() => void release()}
          onRetry={() => void health.refetch()}
        />

        <div className="flex flex-wrap items-center justify-between gap-3">
          <ToggleGroup
            variant="outline"
            size="sm"
            value={[status ?? "all"]}
            onValueChange={(values) => {
              const next = values[0] as AdminJobStatus | "all" | undefined;
              if (next !== undefined) setFilter(next);
            }}
            aria-label={t("admin:jobs.filterLabel")}
          >
            {FILTERS.map((filter) => (
              <ToggleGroupItem key={filter} value={filter}>
                {filter === "all"
                  ? t("admin:jobs.filters.all")
                  : t(statusLabelKey(filter))}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          {selectedFailedIds.length > 0 ? (
            <Button
              type="button"
              size="sm"
              disabled={retry.isPending}
              onClick={() => void retryIds(selectedFailedIds)}
            >
              {retry.isPending ? (
                <LoaderCircle
                  data-icon="inline-start"
                  className="animate-spin"
                />
              ) : null}
              {t("admin:jobs.retrySelected", {
                count: selectedFailedIds.length,
              })}
            </Button>
          ) : null}
        </div>

        {jobs.isError ? (
          <QueryErrorState onRetry={() => jobs.refetch()} />
        ) : null}
        {!jobs.isError && jobs.isLoading ? <JobsTableSkeleton /> : null}
        {!jobs.isError && !jobs.isLoading ? (
          <JobsTable
            jobs={rows}
            filtered={status !== undefined}
            selectedIds={selectedIds}
            onToggle={(id, checked) => {
              setSelectedIds((previous) => {
                const next = new Set(previous);
                if (checked) next.add(id);
                else next.delete(id);
                return next;
              });
            }}
            onToggleAll={(checked) => {
              setSelectedIds(
                checked
                  ? new Set(
                      rows
                        .filter((job) => job.status === "failed")
                        .map((job) => job.id),
                    )
                  : new Set(),
              );
            }}
            onOpen={(id) =>
              void router.navigate({
                to: "/admin/jobs/$jobId",
                params: { jobId: id },
              })
            }
            onRetry={(id) => void retryIds([id])}
          />
        ) : null}
        <PaginationFooter
          hasMore={jobs.hasNextPage === true}
          isFetchingMore={jobs.isFetchingNextPage}
          filterActive
          onLoadMore={() => void jobs.fetchNextPage()}
          labels={{
            fetchingMore: t("admin:jobs.fetchingMore"),
            loadMore: t("admin:jobs.loadMore"),
          }}
        />
      </div>
    </>
  );
}
