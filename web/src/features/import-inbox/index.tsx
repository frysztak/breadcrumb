import * as React from "react";
import { useInfiniteQuery, useMutation } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import {
  Camera,
  CheckCircle2,
  Clock3,
  Copy,
  FileText,
  Link,
  LoaderCircle,
  MoreHorizontal,
  OctagonAlert,
  Pencil,
  Plus,
  RefreshCw,
  Sparkles,
} from "lucide-react";

import { useAuth } from "@/features/auth/use-auth";
import { parseUserMessage, userMessageText } from "@/i18n/user-message";
import { api } from "@/trpc/client";
import { queryClient } from "@/shared/lib/query-client";
import { useRelativeTime } from "@/shared/lib/relative-time";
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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/shared/components/ui/dropdown-menu";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/shared/components/ui/empty";
import { PageActions } from "@/shared/components/page-actions";
import { QueryErrorState } from "@/shared/components/query-error-state";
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
  /** Display name of whoever queued it — the "· by" half of screen 2a's
   * meta column. Null when the creating user has since been deleted. */
  createdBy?: string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}

interface ImportInboxContentProps {
  jobs: InboxJob[];
  isLoading?: boolean;
  hasMore?: boolean;
  isFetchingMore?: boolean;
  isRefreshing?: boolean;
  showAllUsers?: boolean;
  showAdminToggle?: boolean;
  onShowAllUsersChange?: (value: boolean) => void;
  onRefresh?: () => void;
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
 * polling and only changes when React Query is invalidated by SSE.
 *
 * Laid out against screen 2a: one 80px row per import, split into fixed
 * columns (52px mark / flexible label / 130px when·by / 132px status /
 * 200px actions / 28px overflow) so chips and buttons line up vertically
 * down the list instead of ragging against a flex cluster. Below `md` the
 * same row reflows to screen 2d's phone card. */
export function ImportInboxContent({
  jobs,
  isLoading = false,
  hasMore = false,
  isFetchingMore = false,
  isRefreshing = false,
  showAllUsers = false,
  showAdminToggle = false,
  onShowAllUsersChange,
  onRefresh,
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
    // w-full matters: mx-auto gives this flex item an auto cross-axis
    // margin, which switches off `align-items: stretch` and makes it
    // shrink-to-fit. Without it the fixed-column rows below size the whole
    // page to their own min-content and the list stops filling the content
    // column (and, before the columns moved to lg, overflowed it sideways).
    <div className="mx-auto w-full max-w-(--content-max) px-6 pt-8 pb-10">
      <InboxToolbar
        isRefreshing={isRefreshing}
        onRefresh={onRefresh}
        onCapture={onCapture}
      />

      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="type-title tracking-tight text-(--text-strong)">
            {t("inbox:title")}
          </h1>
          {/* 2a's count line is mono at 12px on the DS's 18px step — the
              breakdown reads as a tally, not as prose, so it is not the
              body sans face. */}
          {!isLoading ? (
            <p className="mt-1.5 font-mono text-xs leading-sm font-medium text-(--text-muted)">
              {summaryLine(jobs, t)}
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
        <div className="mt-6 overflow-hidden rounded-xl border border-(--border-subtle) bg-card">
          <InboxRows
            jobs={jobs}
            onReview={onReview}
            onRetry={onRetry}
            onDismiss={(job) => setDismissCandidate(job)}
            onOpenRecipe={onOpenRecipe}
            onOpenLibraryCopy={onOpenLibraryCopy}
          />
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

function InboxToolbar({
  isRefreshing,
  onRefresh,
  onCapture,
}: {
  isRefreshing: boolean;
  onRefresh?: () => void;
  onCapture?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <PageActions>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={t("inbox:refresh")}
        disabled={isRefreshing}
        onClick={onRefresh}
      >
        <RefreshCw className={isRefreshing ? "animate-spin" : undefined} />
      </Button>
      <Button type="button" size="sm" onClick={onCapture}>
        <Plus data-icon="inline-start" />
        {t("common:addRecipe")}
      </Button>
    </PageActions>
  );
}

function InboxRows({
  jobs,
  onReview,
  onRetry,
  onDismiss,
  onOpenRecipe,
  onOpenLibraryCopy,
}: {
  jobs: InboxJob[];
  onReview?: (id: string) => void;
  onRetry?: (id: string) => Promise<void>;
  onDismiss: (job: InboxJob) => void;
  onOpenRecipe?: (id: string) => void;
  onOpenLibraryCopy?: (id: string) => void;
}) {
  return (
    <ul>
      {jobs.map((job) => (
        <InboxRow
          key={job.id}
          job={job}
          onReview={onReview}
          onRetry={onRetry}
          onDismiss={() => onDismiss(job)}
          onOpenRecipe={onOpenRecipe}
          onOpenLibraryCopy={onOpenLibraryCopy}
        />
      ))}
    </ul>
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
  const isPending = status === "queued" || status === "running";
  const createdBy = createdByLabel(job.createdBy, t);
  const createdTime = useRelativeTime(job.createdAt, i18n.language);
  // "2 days ago · Ola" — one column on 2a, one line under the label on 2d.
  const meta =
    createdBy == null ? createdTime : `${createdTime} · ${createdBy}`;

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
    <li className="flex flex-wrap items-start gap-3 border-b border-(--border-subtle) p-3.5 last:border-b-0 lg:grid lg:grid-cols-(--inbox-row) lg:items-center lg:gap-4 lg:px-5 lg:py-3.5">
      <SourceMark job={job} />
      <div className="flex min-w-0 flex-1 flex-col gap-1 lg:flex-none">
        <span className="min-w-0 truncate font-mono text-xs leading-sm font-medium text-(--text-strong) lg:text-sm">
          {sourceLabel(job, t)}
        </span>
        {/* Phone (2d) keeps when·by under the label; the desktop column below
            takes over at md. */}
        <span className="type-meta min-w-0 truncate text-(--text-muted) lg:hidden">
          {meta}
        </span>
        {/* 2b: the failure reason is a plain second line in paprika — no
            icon, no alert box. It is the only sub-line the inbox has. */}
        {status === "failed" && error !== null ? (
          <span className="type-meta text-(--paprika-300)">
            {userMessageText(error)}
          </span>
        ) : null}
      </div>
      <span className="type-meta hidden truncate text-right text-(--text-subtle) lg:block">
        {meta}
      </span>
      <span className="flex flex-none justify-end">
        <StatusBadge status={status} />
      </span>
      <span className="flex basis-full flex-wrap items-center justify-end gap-2 lg:basis-auto lg:flex-nowrap">
        {/* In-flight rows carry no buttons on 2a — the spinner and the
            progress word sit where the actions would be. */}
        {isPending ? (
          <span className="type-meta flex items-center gap-2 text-(--text-subtle)">
            <LoaderCircle className="size-3.5 animate-spin" />
            {stepLabel(status, job.step, t)}
          </span>
        ) : null}
        {status === "needs_review" ? (
          <Button type="button" size="sm" onClick={() => onReview?.(job.id)}>
            <Pencil data-icon="inline-start" />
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
        {status === "done" && job.recipeId !== null ? (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => onOpenRecipe?.(job.recipeId!)}
          >
            {t("inbox:actions.openRecipe")}
          </Button>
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
      </span>
      <RowMenu job={job} status={status} onDismiss={onDismiss} />
    </li>
  );
}

/** 2a's trailing 28px overflow button. The mockup labels it "Import log",
 * which has no backing surface in phase 1, so it carries the row's real
 * secondary actions instead: the source link, and Discard for the states
 * the API lets you hide (failed keeps Discard inline, as drawn). When a row
 * has neither, an empty box holds the column open so the buttons above it
 * stay aligned down the list. */
function RowMenu({
  job,
  status,
  onDismiss,
}: {
  job: InboxJob;
  status: InboxStatus;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  const canCopy = job.inputKind === "url" && job.inputRef !== null;
  const canDismiss = status === "done" || status === "duplicate";

  if (!canCopy && !canDismiss) {
    return <span aria-hidden className="hidden size-7 flex-none lg:block" />;
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="hidden flex-none lg:inline-flex"
            aria-label={t("inbox:rowMenu")}
          >
            <MoreHorizontal />
          </Button>
        }
      />
      <DropdownMenuContent align="end">
        {canCopy ? (
          <DropdownMenuItem
            onClick={() => {
              void navigator.clipboard
                .writeText(job.inputRef!)
                .then(() =>
                  toast.add({ type: "success", title: t("inbox:copied") }),
                );
            }}
          >
            <Copy />
            {t("inbox:actions.copySource")}
          </DropdownMenuItem>
        ) : null}
        {canDismiss ? (
          <DropdownMenuItem variant="destructive" onClick={onDismiss}>
            {t("inbox:actions.dismiss")}
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** 52px tile on 2a, 40px on 2d. The warm gradient and the dim crumb-500
 * glyph are what keep it from reading as a second card. */
function SourceMark({ job }: { job: InboxJob }) {
  const { t } = useTranslation();
  if (job.inputKind === "image" && job.blobId !== null) {
    return (
      <img
        src={`/api/blobs/${job.blobId}`}
        alt={t("inbox:source.photoAlt")}
        className="size-10 shrink-0 rounded-md border border-(--border-subtle) object-cover lg:size-13"
      />
    );
  }
  const Icon =
    job.inputKind === "url"
      ? Link
      : job.inputKind === "text"
        ? FileText
        : job.inputKind === "image"
          ? Camera
          : Clock3;
  return (
    <div className="flex size-10 shrink-0 items-center justify-center rounded-md border border-(--border-subtle) bg-[linear-gradient(155deg,var(--crumb-750),var(--crumb-850))] text-(--crumb-500) lg:size-13">
      <Icon className="size-4 lg:size-[18px]" />
    </div>
  );
}

/** DS badge tones, with the status glyph 2a puts inside every chip. */
function StatusBadge({ status }: { status: InboxStatus }) {
  const { t } = useTranslation();
  const details = {
    queued: { key: "queued", variant: "neutral" as const, icon: Clock3 },
    running: { key: "running", variant: "info" as const, icon: RefreshCw },
    needs_review: {
      key: "needsReview",
      variant: "primary" as const,
      icon: Pencil,
    },
    failed: { key: "failed", variant: "danger" as const, icon: OctagonAlert },
    done: { key: "done", variant: "success" as const, icon: CheckCircle2 },
    duplicate: { key: "duplicate", variant: "neutral" as const, icon: Copy },
  }[status];
  const Icon = details.icon;
  return (
    <Badge variant={details.variant}>
      <Icon data-icon="inline-start" />
      {t(`inbox:status.${details.key}`)}
    </Badge>
  );
}

function InboxSkeleton() {
  return (
    <div className="mt-6 overflow-hidden rounded-xl border border-(--border-subtle) bg-card">
      {[0, 1, 2].map((index) => (
        <div
          key={index}
          className="flex items-center gap-3 border-b border-(--border-subtle) p-3.5 last:border-b-0 lg:grid lg:grid-cols-(--inbox-row) lg:items-center lg:gap-4 lg:px-5 lg:py-3.5"
        >
          <Skeleton className="size-10 rounded-md lg:size-13" />
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <Skeleton className="h-[18px] w-2/5" />
          </div>
          <Skeleton className="hidden h-4 lg:block" />
          <Skeleton className="h-5 w-24 rounded-full" />
          <Skeleton className="hidden h-7 lg:block" />
        </div>
      ))}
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

/**
 * Screen 2a's count line: "6 imports · 2 need review · 2 failed · 2 still
 * working". Zero-count segments drop out rather than printing "0 failed".
 * The tally covers the pages currently loaded, which is the whole inbox
 * until the list is long enough to paginate.
 */
export function summaryLine(
  jobs: InboxJob[],
  t: (key: string, options?: Record<string, unknown>) => string,
): string {
  const count = (status: InboxStatus) =>
    jobs.filter((job) => normaliseStatus(job.status) === status).length;
  const needsReview = count("needs_review");
  const failed = count("failed");
  const working = count("queued") + count("running");
  return [
    t("inbox:summary.total", { count: jobs.length }),
    needsReview > 0
      ? t("inbox:summary.needsReview", { count: needsReview })
      : null,
    failed > 0 ? t("inbox:summary.failed", { count: failed }) : null,
    working > 0 ? t("inbox:summary.working", { count: working }) : null,
  ]
    .filter((part): part is string => part !== null)
    .join(" · ");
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
    video_fetch: "inbox:step.videoFetch",
    transcribe: "inbox:step.transcribe",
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

/**
 * The row label. Screen 2a shows the whole source path
 * ("smittenkitchen.com/olive-oil-granola"), not just the host — two imports
 * from the same site are otherwise indistinguishable in the list. The row
 * truncates it, so length is a layout concern rather than a labelling one.
 */
export function sourceLabel(
  job: Pick<InboxJob, "inputKind" | "inputRef">,
  t: (key: string) => string,
): string {
  if (
    (job.inputKind === "url" || job.inputKind === "video") &&
    job.inputRef !== null &&
    /^https?:\/\//i.test(job.inputRef)
  ) {
    try {
      const url = new URL(job.inputRef);
      const path = url.pathname === "/" ? "" : url.pathname.replace(/\/$/, "");
      return `${url.hostname}${path}`;
    } catch {
      return job.inputRef;
    }
  }
  if (job.inputKind === "text") return t("inbox:source.text");
  if (job.inputKind === "image") return job.inputRef ?? t("inbox:source.image");
  if (job.inputKind === "video") return job.inputRef ?? t("inbox:source.video");
  return t("inbox:source.unknown");
}

export function createdByLabel(
  createdBy: string | null | undefined,
  t: (key: string) => string,
): string | null {
  if (createdBy == null) return null;
  return createdBy === "You" ? t("recipe:detail.you") : createdBy;
}

export { formatRelativeTime as relativeTime } from "@/shared/lib/relative-time";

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

  if (imports.isError) {
    return (
      <>
        <title>{t("inbox:title")}</title>
        <div className="mx-auto max-w-(--content-max) px-6 pt-8">
          <QueryErrorState onRetry={() => imports.refetch()} />
        </div>
      </>
    );
  }

  return (
    <>
      <title>{t("inbox:title")}</title>
      <ImportInboxContent
        jobs={jobs}
        isLoading={imports.isLoading}
        hasMore={imports.hasNextPage}
        isFetchingMore={imports.isFetchingNextPage}
        // Refetching, but not the first load (that has its own skeleton) and
        // not a "load more" (that spins on its own button).
        isRefreshing={imports.isRefetching}
        showAllUsers={showAllUsers}
        showAdminToggle={user?.role === "admin"}
        onShowAllUsersChange={setShowAllUsers}
        onRefresh={() =>
          void queryClient.invalidateQueries(api.jobs.pathFilter())
        }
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
    </>
  );
}
