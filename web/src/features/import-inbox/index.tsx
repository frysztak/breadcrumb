import * as React from "react";
import { useInfiniteQuery, useMutation } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import {
  Camera,
  CheckCircle2,
  CircleAlert,
  Clock3,
  FileText,
  Link2,
  LoaderCircle,
  RefreshCw,
  Sparkles,
} from "lucide-react";

import { useAuth } from "@/features/auth/use-auth";
import { parseUserMessage, userMessageText } from "@/i18n/user-message";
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
import { Badge } from "@/shared/components/ui/badge";
import { Button } from "@/shared/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/shared/components/ui/empty";
import { Skeleton } from "@/shared/components/ui/skeleton";
import { toast } from "@/shared/components/ui/toast";

export type InboxStatus =
  "queued" | "running" | "needs_review" | "failed" | "done" | "duplicate";

/** UI projection of jobs.list. `duplicate` is accepted defensively so the
 * inbox renders the eventual dedupe state without leaking raw enum text. */
export interface InboxJob {
  id: string;
  inputKind: "url" | "image" | "text" | "video";
  inputRef: string | null;
  blobId: string | null;
  status: InboxStatus;
  step: string | null;
  lastError: string | null;
  recipeId: string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}

interface ImportInboxContentProps {
  jobs: InboxJob[];
  isLoading?: boolean;
  hasMore?: boolean;
  isFetchingMore?: boolean;
  showAllUsers?: boolean;
  showAdminToggle?: boolean;
  onShowAllUsersChange?: (value: boolean) => void;
  onLoadMore?: () => void;
  onReview?: (id: string) => void;
  onRetry?: (id: string) => Promise<void>;
  onDismiss?: (id: string) => Promise<void>;
  onOpenRecipe?: (id: string) => void;
  onOpenLibraryCopy?: (id: string) => void;
  onCapture?: () => void;
}

/** Presentational queue surface with a Storybook-friendly data seam. The page
 * below supplies cursor pagination and mutations; this component contains no
 * polling and only changes when React Query is invalidated by SSE. */
export function ImportInboxContent({
  jobs,
  isLoading = false,
  hasMore = false,
  isFetchingMore = false,
  showAllUsers = false,
  showAdminToggle = false,
  onShowAllUsersChange,
  onLoadMore,
  onReview,
  onRetry,
  onDismiss,
  onOpenRecipe,
  onOpenLibraryCopy,
  onCapture,
}: ImportInboxContentProps) {
  const { t } = useTranslation();
  const [dismissCandidate, setDismissCandidate] =
    React.useState<InboxJob | null>(null);
  const [isDismissing, setIsDismissing] = React.useState(false);

  const dismiss = async () => {
    if (dismissCandidate === null || onDismiss === undefined) return;
    setIsDismissing(true);
    try {
      await onDismiss(dismissCandidate.id);
      setDismissCandidate(null);
    } catch {
      // The page-level mutation already presents the translated failure toast.
    } finally {
      setIsDismissing(false);
    }
  };

  return (
    <div className="mx-auto max-w-(--content-max) px-6 pt-8 pb-10">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl font-medium tracking-tight text-foreground">
            {t("inbox:title")}
          </h1>
          {!isLoading ? (
            <p className="mt-1 text-sm text-muted-foreground">
              {t("inbox:summary", { count: jobs.length })}
            </p>
          ) : null}
        </div>
        {showAdminToggle ? (
          <label className="flex items-center gap-2 text-sm text-muted-foreground">
            <input
              type="checkbox"
              checked={showAllUsers}
              onChange={(event) => onShowAllUsersChange?.(event.target.checked)}
              className="size-4 accent-primary"
            />
            {t("inbox:adminToggle")}
          </label>
        ) : null}
      </div>

      {isLoading ? <InboxSkeleton /> : null}
      {!isLoading && jobs.length === 0 ? (
        <Empty className="mt-6 min-h-72 border border-dashed bg-card">
          <EmptyMedia
            variant="default"
            className="size-13 rounded-full border border-border bg-muted text-primary"
          >
            <CheckCircle2 />
          </EmptyMedia>
          <EmptyHeader>
            <EmptyTitle className="font-display text-xl font-medium">
              {t("inbox:emptyTitle")}
            </EmptyTitle>
            <EmptyDescription className="max-w-[42ch]">
              {t("inbox:empty")}
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button type="button" onClick={onCapture}>
              <Sparkles data-icon="inline-start" />
              {t("inbox:emptyAction")}
            </Button>
          </EmptyContent>
        </Empty>
      ) : null}
      {!isLoading && jobs.length > 0 ? (
        <div className="mt-6 overflow-hidden rounded-xl border bg-card">
          <ul>
            {jobs.map((job) => (
              <InboxRow
                key={job.id}
                job={job}
                onReview={onReview}
                onRetry={onRetry}
                onDismiss={() => setDismissCandidate(job)}
                onOpenRecipe={onOpenRecipe}
                onOpenLibraryCopy={onOpenLibraryCopy}
              />
            ))}
          </ul>
        </div>
      ) : null}
      {hasMore ? (
        <div className="mt-5 flex justify-center">
          <Button
            type="button"
            variant="outline"
            disabled={isFetchingMore}
            onClick={onLoadMore}
          >
            {isFetchingMore ? (
              <LoaderCircle data-icon="inline-start" className="animate-spin" />
            ) : null}
            {t("inbox:actions.loadMore")}
          </Button>
        </div>
      ) : null}

      <AlertDialog
        open={dismissCandidate !== null}
        onOpenChange={(open) => {
          if (!open && !isDismissing) setDismissCandidate(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("inbox:dismissDialog.title")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {dismissCandidate === null
                ? null
                : t("inbox:dismissDialog.description", {
                    source: sourceLabel(dismissCandidate, t),
                  })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isDismissing}>
              {t("inbox:dismissDialog.cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={isDismissing}
              onClick={() => void dismiss()}
            >
              {isDismissing ? (
                <LoaderCircle
                  data-icon="inline-start"
                  className="animate-spin"
                />
              ) : null}
              {t("inbox:dismissDialog.confirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function InboxRow({
  job,
  onReview,
  onRetry,
  onDismiss,
  onOpenRecipe,
  onOpenLibraryCopy,
}: {
  job: InboxJob;
  onReview?: (id: string) => void;
  onRetry?: (id: string) => Promise<void>;
  onDismiss: () => void;
  onOpenRecipe?: (id: string) => void;
  onOpenLibraryCopy?: (id: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const [isRetrying, setIsRetrying] = React.useState(false);
  const status = normaliseStatus(job.status);
  const error = parseUserMessage(job.lastError);

  const retry = async () => {
    if (onRetry === undefined) return;
    setIsRetrying(true);
    try {
      await onRetry(job.id);
    } catch {
      // The page-level mutation already presents the translated failure toast.
    } finally {
      setIsRetrying(false);
    }
  };

  return (
    <li className="flex flex-col gap-3 border-b p-4 last:border-b-0 md:flex-row md:items-center md:gap-4">
      <SourceMark job={job} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-foreground">
          {sourceLabel(job, t)}
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          {relativeTime(job.createdAt, i18n.language)}
        </p>
        {status === "running" || status === "queued" ? (
          <p className="mt-2 flex items-center gap-1.5 text-sm text-muted-foreground">
            {status === "running" ? (
              <LoaderCircle className="size-3.5 animate-spin" />
            ) : (
              <Clock3 className="size-3.5" />
            )}
            {stepLabel(status, job.step, t)}
          </p>
        ) : null}
        {status === "failed" && error !== null ? (
          <p className="mt-2 flex items-start gap-1.5 text-sm text-destructive">
            <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
            <span>{userMessageText(error)}</span>
          </p>
        ) : null}
        {status === "needs_review" ? (
          <p className="mt-2 text-sm text-muted-foreground">
            {t("inbox:step.readyForReview")}
          </p>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-2 md:justify-end">
        <StatusBadge status={status} />
        {status === "needs_review" ? (
          <Button type="button" size="sm" onClick={() => onReview?.(job.id)}>
            {t("inbox:actions.review")}
          </Button>
        ) : null}
        {status === "failed" ? (
          <>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={isRetrying}
              onClick={() => void retry()}
            >
              {isRetrying ? (
                <LoaderCircle
                  data-icon="inline-start"
                  className="animate-spin"
                />
              ) : (
                <RefreshCw data-icon="inline-start" />
              )}
              {t("inbox:actions.retry")}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={onDismiss}>
              {t("inbox:actions.dismiss")}
            </Button>
          </>
        ) : null}
        {status === "done" ? (
          <>
            {job.recipeId !== null ? (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => onOpenRecipe?.(job.recipeId!)}
              >
                {t("inbox:actions.openRecipe")}
              </Button>
            ) : null}
            <Button type="button" size="sm" variant="ghost" onClick={onDismiss}>
              {t("inbox:actions.dismiss")}
            </Button>
          </>
        ) : null}
        {status === "duplicate" && job.recipeId !== null ? (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => onOpenLibraryCopy?.(job.recipeId!)}
          >
            {t("inbox:actions.openLibraryCopy")}
          </Button>
        ) : null}
      </div>
    </li>
  );
}

function SourceMark({ job }: { job: InboxJob }) {
  const { t } = useTranslation();
  if (job.inputKind === "image" && job.blobId !== null) {
    return (
      <img
        src={`/api/blobs/${job.blobId}`}
        alt={t("inbox:source.photoAlt")}
        className="size-12 shrink-0 rounded-lg border border-border object-cover"
      />
    );
  }
  const Icon =
    job.inputKind === "url"
      ? Link2
      : job.inputKind === "text"
        ? FileText
        : job.inputKind === "image"
          ? Camera
          : Clock3;
  return (
    <div className="flex size-12 shrink-0 items-center justify-center rounded-lg border bg-muted text-muted-foreground">
      <Icon />
    </div>
  );
}

function StatusBadge({ status }: { status: InboxStatus }) {
  const { t } = useTranslation();
  const details = {
    queued: { key: "queued", variant: "secondary" as const },
    running: { key: "running", variant: "secondary" as const },
    needs_review: { key: "needsReview", variant: "default" as const },
    failed: { key: "failed", variant: "destructive" as const },
    done: { key: "done", variant: "outline" as const },
    duplicate: { key: "duplicate", variant: "outline" as const },
  }[status];
  return (
    <Badge variant={details.variant}>{t(`inbox:status.${details.key}`)}</Badge>
  );
}

function InboxSkeleton() {
  return (
    <div className="mt-6 overflow-hidden rounded-xl border bg-card p-4">
      <div className="flex flex-col gap-4">
        {[0, 1, 2].map((index) => (
          <div key={index} className="flex items-center gap-4">
            <Skeleton className="size-12" />
            <div className="flex flex-1 flex-col gap-2">
              <Skeleton className="h-4 w-2/5" />
              <Skeleton className="h-3 w-1/4" />
            </div>
            <Skeleton className="h-5 w-20" />
          </div>
        ))}
      </div>
    </div>
  );
}

function normaliseStatus(status: string): InboxStatus {
  switch (status) {
    case "queued":
    case "running":
    case "needs_review":
    case "failed":
    case "done":
    case "duplicate":
      return status;
    default:
      return "queued";
  }
}

function stepLabel(
  status: InboxStatus,
  step: string | null,
  t: (key: string) => string,
): string {
  if (status === "queued") return t("inbox:step.waiting");
  const keys: Record<string, string> = {
    ingest: "inbox:step.ingest",
    fetch: "inbox:step.fetch",
    structure: "inbox:step.structure",
    vision_extract: "inbox:step.visionExtract",
    translate: "inbox:step.translate",
    parse_ingredients: "inbox:step.parseIngredients",
    match_foods: "inbox:step.matchFoods",
    suggest_tags: "inbox:step.suggestTags",
    embed: "inbox:step.embed",
    dedupe: "inbox:step.dedupe",
  };
  return t(keys[step ?? ""] ?? "inbox:step.waiting");
}

export function sourceLabel(
  job: Pick<InboxJob, "inputKind" | "inputRef">,
  t: (key: string) => string,
): string {
  if (job.inputKind === "url" && job.inputRef !== null) {
    try {
      return new URL(job.inputRef).hostname;
    } catch {
      return job.inputRef;
    }
  }
  if (job.inputKind === "text") return t("inbox:source.text");
  if (job.inputKind === "image") return job.inputRef ?? t("inbox:source.image");
  if (job.inputKind === "video") return job.inputRef ?? t("inbox:source.video");
  return t("inbox:source.unknown");
}

export function relativeTime(value: Date | string, locale: string): string {
  const seconds = Math.round((new Date(value).getTime() - Date.now()) / 1_000);
  const units: Array<[Intl.RelativeTimeFormatUnit, number]> = [
    ["year", 31_536_000],
    ["month", 2_592_000],
    ["week", 604_800],
    ["day", 86_400],
    ["hour", 3_600],
    ["minute", 60],
    ["second", 1],
  ];
  const [unit, divisor] =
    units.find(([, size]) => Math.abs(seconds) >= size) ??
    units[units.length - 1]!;
  return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(
    Math.round(seconds / divisor),
    unit,
  );
}

export function ImportInboxPage() {
  const { t } = useTranslation();
  const router = useRouter();
  const { user } = useAuth();
  const [showAllUsers, setShowAllUsers] = React.useState(false);
  const imports = useInfiniteQuery(
    api.jobs.list.infiniteQueryOptions(
      { all: showAllUsers, limit: 25 },
      { getNextPageParam: (lastPage) => lastPage.nextCursor },
    ),
  );
  const retry = useMutation(
    api.jobs.retry.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries(api.jobs.pathFilter()),
    }),
  );
  const dismiss = useMutation(
    api.jobs.dismiss.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries(api.jobs.pathFilter()),
    }),
  );
  const jobs = imports.data?.pages.flatMap((page) => page.items) ?? [];

  const mutate = async (action: () => Promise<unknown>): Promise<void> => {
    try {
      await action();
    } catch (error) {
      toast.add({ type: "error", title: t("inbox:actionError") });
      throw error;
    }
  };

  return (
    <ImportInboxContent
      jobs={jobs}
      isLoading={imports.isLoading}
      hasMore={imports.hasNextPage}
      isFetchingMore={imports.isFetchingNextPage}
      showAllUsers={showAllUsers}
      showAdminToggle={user?.role === "admin"}
      onShowAllUsersChange={setShowAllUsers}
      onLoadMore={() => void imports.fetchNextPage()}
      onCapture={() => void router.navigate({ to: "/capture" })}
      onReview={(id) =>
        void router.navigate({ to: "/review/$jobId", params: { jobId: id } })
      }
      onRetry={(id) => mutate(() => retry.mutateAsync({ id }))}
      onDismiss={(id) => mutate(() => dismiss.mutateAsync({ id }))}
      onOpenRecipe={(recipeId) =>
        void router.navigate({
          to: "/recipes/$recipeId",
          params: { recipeId },
        })
      }
      onOpenLibraryCopy={(recipeId) =>
        void router.navigate({
          to: "/recipes/$recipeId",
          params: { recipeId },
        })
      }
    />
  );
}
