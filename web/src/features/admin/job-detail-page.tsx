import * as React from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import {
  Camera,
  Clipboard,
  ExternalLink,
  FileText,
  Film,
  Link2,
  LoaderCircle,
  RefreshCw,
} from "lucide-react";

import { parseUserMessage, userMessageText } from "@/i18n/user-message";
import { formatDateTime } from "@/i18n/format";
import { useClock } from "@/shared/lib/relative-time";
import { api } from "@/trpc/client";
import { queryClient } from "@/shared/lib/query-client";
import { QueryErrorState } from "@/shared/components/query-error-state";
import { Badge } from "@/shared/components/ui/badge";
import { Button } from "@/shared/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/shared/components/ui/card";
import { Separator } from "@/shared/components/ui/separator";
import { Skeleton } from "@/shared/components/ui/skeleton";
import { toast } from "@/shared/components/ui/toast";

import {
  formatMicros,
  inputLabelKey,
  inputRefLabel,
  statusLabelKey,
  statusVariant,
  stepLabelKey,
  type AdminJobDetail,
} from "./admin-utils";

export function JobDetailPage({ jobId }: { jobId: string }) {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const now = useClock();
  const query = useQuery(api.admin.jobs.byId.queryOptions({ id: jobId }));
  const retry = useMutation(api.admin.jobs.retryBulk.mutationOptions());

  if (query.isLoading) return <JobDetailSkeleton />;
  if (query.isError || query.data === undefined) {
    return (
      <div className="mx-auto w-full max-w-(--content-max) px-4 pt-7 md:px-6">
        <QueryErrorState onRetry={() => query.refetch()} />
      </div>
    );
  }

  const job = query.data;
  const source = job.inputRef ?? t(inputRefLabel(job.inputKind, job.inputRef));
  const error = parseUserMessage(job.lastError);
  const exhausted =
    job.queueState !== null &&
    job.queueState.attempts >= job.queueState.maxAttempts;
  const scheduled =
    job.queueState !== null && new Date(job.queueState.runAt).getTime() > now;
  const retryJob = async () => {
    if (retry.isPending || job.status !== "failed") return;
    try {
      const result = await retry.mutateAsync({ ids: [job.id] });
      if (result.succeeded.includes(job.id)) {
        toast.add({
          type: "success",
          title: t("admin:jobs.detail.retrySuccess"),
        });
        await queryClient.invalidateQueries(api.admin.jobs.pathFilter());
        await query.refetch();
      } else {
        toast.add({ type: "error", title: t("admin:jobs.detail.retryFailed") });
      }
    } catch {
      toast.add({ type: "error", title: t("admin:errors.generic") });
    }
  };

  return (
    <>
      <title>{t("admin:jobs.detail.title")}</title>
      <div className="mx-auto flex w-full max-w-(--content-max) flex-col gap-5 px-4 pt-7 pb-10 md:px-6">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 items-start gap-3">
            <InputIcon kind={job.inputKind} />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="font-display text-2xl font-medium tracking-tight text-foreground">
                  {t(inputLabelKey(job.inputKind))}
                </h1>
                <Badge variant={statusVariant(job.status, job.wedged)}>
                  {job.wedged
                    ? t("admin:jobs.status.wedged")
                    : t(statusLabelKey(job.status))}
                </Badge>
              </div>
              <p className="mt-1 max-w-2xl truncate font-mono text-xs text-muted-foreground md:text-sm">
                {source}
              </p>
              <p className="mt-1 text-sm text-muted-foreground">
                {t("admin:jobs.detail.ownerId")}: {job.createdByUserId}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              render={<Link to="/admin/jobs" />}
              variant="ghost"
              size="sm"
            >
              {t("admin:jobs.detail.back")}
            </Button>
            {job.status === "failed" ? (
              <Button
                type="button"
                size="sm"
                disabled={retry.isPending}
                onClick={() => void retryJob()}
              >
                {retry.isPending ? (
                  <LoaderCircle
                    data-icon="inline-start"
                    className="animate-spin"
                  />
                ) : (
                  <RefreshCw data-icon="inline-start" />
                )}
                {retry.isPending
                  ? t("admin:jobs.detail.retrying")
                  : t("admin:jobs.detail.retry")}
              </Button>
            ) : null}
            {job.recipeId !== null ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() =>
                  void router.navigate({
                    to: "/recipes/$recipeId",
                    params: { recipeId: job.recipeId! },
                  })
                }
              >
                <ExternalLink data-icon="inline-start" />
                {t("admin:jobs.detail.openRecipe")}
              </Button>
            ) : null}
            {job.status === "needs_review" ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() =>
                  void router.navigate({
                    to: "/review/$jobId",
                    params: { jobId: job.id },
                  })
                }
              >
                {t("admin:jobs.detail.openReview")}
              </Button>
            ) : null}
          </div>
        </header>

        <div className="grid gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(280px,0.8fr)]">
          <div className="flex min-w-0 flex-col gap-4">
            <InputCard job={job} source={source} />
            {job.status === "failed" ? (
              <FailureCard
                job={job}
                error={error}
                exhausted={exhausted}
                scheduled={scheduled}
              />
            ) : null}
            <TraceCard job={job} locale={i18n.language} />
          </div>
          <div className="flex min-w-0 flex-col gap-4">
            <FactsCard job={job} />
            <QueueCard job={job} />
            <Card>
              <CardHeader>
                <CardTitle>{t("admin:jobs.detail.pipeline")}</CardTitle>
                <CardDescription>
                  {t("admin:jobs.detail.pipelineHint")}
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm">
                  <span className="size-2 rounded-full bg-primary" />
                  {t(stepLabelKey(job.step))}
                </div>
              </CardContent>
            </Card>
          </div>
        </div>
      </div>
    </>
  );
}

function InputCard({ job, source }: { job: AdminJobDetail; source: string }) {
  const { t } = useTranslation();
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("admin:jobs.detail.inputTitle")}</CardTitle>
        <CardDescription>{t(inputLabelKey(job.inputKind))}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {job.inputKind === "image" && job.blobId !== null ? (
          <img
            src={`/api/blobs/${job.blobId}`}
            alt={t("admin:jobs.detail.inputImageAlt")}
            className="max-h-96 w-full rounded-lg border border-border object-contain"
          />
        ) : null}
        {job.inputKind === "video" && job.blobId !== null ? (
          <video
            controls
            preload="metadata"
            src={`/api/blobs/${job.blobId}`}
            aria-label={t("admin:jobs.detail.inputVideo")}
            className="max-h-96 w-full rounded-lg border border-border bg-card"
          />
        ) : null}
        {job.inputKind === "url" ||
        (job.inputKind === "video" && source.startsWith("http")) ? (
          <a
            href={source}
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-2 break-all text-sm text-primary underline-offset-4 hover:underline"
          >
            <Link2 data-icon="inline-start" />
            {source}
          </a>
        ) : null}
        {job.inputKind === "text" && job.readerText !== null ? (
          <details>
            <summary className="cursor-pointer text-sm font-medium">
              {t("admin:jobs.detail.readerText")}
            </summary>
            <pre className="mt-3 max-h-72 overflow-auto whitespace-pre-wrap rounded-lg border border-border bg-muted/40 p-3 font-sans text-sm leading-6">
              {job.readerText}
            </pre>
          </details>
        ) : null}
        {job.inputKind === "url" && job.extractionPath !== null ? (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-muted-foreground">
              {t("admin:jobs.detail.extractionPath")}
            </span>
            <Badge variant="outline">{job.extractionPath}</Badge>
          </div>
        ) : null}
        {job.inputKind === "video" &&
        job.blobId === null &&
        !source.startsWith("http") ? (
          <p className="text-sm text-muted-foreground">
            {t("admin:jobs.detail.noInput")}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}

function FactsCard({ job }: { job: AdminJobDetail }) {
  const { t } = useTranslation();
  const copyId = () => {
    const clipboard = navigator.clipboard;
    if (clipboard === undefined) return;
    void clipboard.writeText(job.id).then(() => {
      toast.add({ type: "success", title: t("admin:jobs.detail.copied") });
    });
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("admin:jobs.detail.facts")}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-sm">
        <FactRow label={t("admin:jobs.detail.jobId")}>
          <span className="min-w-0 truncate font-mono text-xs">{job.id}</span>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t("admin:jobs.detail.copyId")}
            title={t("admin:jobs.detail.copyId")}
            onClick={copyId}
          >
            <Clipboard />
          </Button>
        </FactRow>
        <FactRow label={t("admin:jobs.detail.created")}>
          {formatDateTime(job.createdAt, {
            dateStyle: "medium",
            timeStyle: "short",
          })}
        </FactRow>
        <FactRow label={t("admin:jobs.detail.updated")}>
          {formatDateTime(job.updatedAt, {
            dateStyle: "medium",
            timeStyle: "short",
          })}
        </FactRow>
        <FactRow label={t("admin:jobs.detail.translate")}>
          {job.translate ? t("admin:yes") : t("admin:no")}
        </FactRow>
        <FactRow label={t("admin:jobs.detail.dismissed")}>
          {job.dismissedAt === null
            ? t("admin:no")
            : formatDateTime(job.dismissedAt, { dateStyle: "medium" })}
        </FactRow>
      </CardContent>
    </Card>
  );
}

function QueueCard({ job }: { job: AdminJobDetail }) {
  const { t } = useTranslation();
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("admin:jobs.detail.queue")}</CardTitle>
        <CardDescription>
          {job.wedged
            ? t("admin:jobs.detail.wedgedHint")
            : t("admin:jobs.detail.queueHint")}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-sm">
        {job.queueState === null ? (
          <p className="text-muted-foreground">
            {t("admin:jobs.detail.noQueue")}
          </p>
        ) : (
          <>
            <FactRow label={t("admin:jobs.detail.runAt")}>
              {formatDateTime(job.queueState.runAt, {
                dateStyle: "medium",
                timeStyle: "short",
              })}
            </FactRow>
            <FactRow label={t("admin:jobs.detail.lockedAt")}>
              {job.queueState.lockedAt === null
                ? t("admin:jobs.detail.notLocked")
                : formatDateTime(job.queueState.lockedAt, {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })}
            </FactRow>
            <FactRow label={t("admin:jobs.detail.lockedBy")}>
              {job.queueState.lockedBy ?? t("admin:jobs.detail.notLocked")}
            </FactRow>
            <FactRow label={t("admin:jobs.detail.queueAttempts")}>
              {t("admin:jobs.detail.attemptsValue", {
                attempts: job.queueState.attempts,
                maxAttempts: job.queueState.maxAttempts,
              })}
            </FactRow>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function FailureCard({
  job,
  error,
  exhausted,
  scheduled,
}: {
  job: AdminJobDetail;
  error: ReturnType<typeof parseUserMessage>;
  exhausted: boolean;
  scheduled: boolean;
}) {
  const { t } = useTranslation();
  return (
    <Card className="border-(--destructive-soft-border)">
      <CardHeader>
        <CardTitle>{t("admin:jobs.detail.failure")}</CardTitle>
        <CardDescription>
          {exhausted
            ? t("admin:jobs.detail.exhausted")
            : t("admin:jobs.detail.retryMayHelp")}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <p className="text-sm leading-6 text-foreground">
          {error
            ? userMessageText(error)
            : t("admin:jobs.detail.unknownFailure")}
        </p>
        <Separator />
        <div className="flex flex-wrap gap-x-5 gap-y-2 text-xs text-muted-foreground">
          <span>
            {t("admin:jobs.detail.attemptsValue", {
              attempts: job.attempts,
              maxAttempts: job.queueState?.maxAttempts ?? "—",
            })}
          </span>
          <span>
            {scheduled
              ? t("admin:jobs.detail.scheduled", {
                  date: formatDateTime(job.queueState!.runAt, {
                    dateStyle: "medium",
                    timeStyle: "short",
                  }),
                })
              : t("admin:jobs.detail.noRetryScheduled")}
          </span>
        </div>
      </CardContent>
    </Card>
  );
}

function TraceCard({ job, locale }: { job: AdminJobDetail; locale: string }) {
  const { t } = useTranslation();
  const hasUnknownCost = job.trace.some((item) => item.costMicros === null);
  const total = hasUnknownCost
    ? null
    : job.trace.reduce((sum, item) => sum + (item.costMicros ?? 0), 0);
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("admin:jobs.detail.trace")}</CardTitle>
        <CardDescription>{t("admin:jobs.detail.traceHint")}</CardDescription>
      </CardHeader>
      <CardContent>
        {job.trace.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {t("admin:jobs.detail.traceEmpty")}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[520px] text-left text-xs">
              <thead className="text-muted-foreground">
                <tr className="border-b border-border">
                  <th className="px-2 py-2 font-medium">
                    {t("admin:jobs.detail.step")}
                  </th>
                  <th className="px-2 py-2 font-medium">
                    {t("admin:jobs.detail.model")}
                  </th>
                  <th className="px-2 py-2 text-right font-medium">
                    {t("admin:jobs.detail.promptTokens")}
                  </th>
                  <th className="px-2 py-2 text-right font-medium">
                    {t("admin:jobs.detail.completionTokens")}
                  </th>
                  <th className="px-2 py-2 text-right font-medium">
                    {t("admin:jobs.detail.cost")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {job.trace.map((item) => (
                  <tr
                    key={item.id}
                    className="border-b border-border last:border-0"
                  >
                    <td className="px-2 py-2">{t(stepLabelKey(item.task))}</td>
                    <td className="px-2 py-2 font-mono text-muted-foreground">
                      {item.model}
                    </td>
                    <td className="px-2 py-2 text-right font-mono">
                      {item.promptTokens}
                    </td>
                    <td className="px-2 py-2 text-right font-mono">
                      {item.completionTokens}
                    </td>
                    <td className="px-2 py-2 text-right font-mono">
                      {item.costMicros === null
                        ? "—"
                        : formatMicros(item.costMicros, locale)}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={4} className="px-2 pt-3 text-right font-medium">
                    {t("admin:jobs.detail.total")}
                  </td>
                  <td className="px-2 pt-3 text-right font-mono font-medium">
                    {total === null ? "—" : formatMicros(total, locale)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function FactRow({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-w-0 items-center justify-between gap-3">
      <span className="shrink-0 text-muted-foreground">{label}</span>
      <span className="flex min-w-0 items-center justify-end gap-1 text-right">
        {children}
      </span>
    </div>
  );
}

function InputIcon({ kind }: { kind: AdminJobDetail["inputKind"] }) {
  const Icon =
    kind === "url"
      ? Link2
      : kind === "image"
        ? Camera
        : kind === "video"
          ? Film
          : FileText;
  return (
    <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
      <Icon />
    </span>
  );
}

function JobDetailSkeleton() {
  return (
    <div className="mx-auto flex w-full max-w-(--content-max) flex-col gap-5 px-4 pt-7 md:px-6">
      <div className="flex items-center gap-3">
        <Skeleton className="size-10 rounded-lg" />
        <div className="flex flex-col gap-2">
          <Skeleton className="h-7 w-48" />
          <Skeleton className="h-4 w-72" />
        </div>
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <Skeleton className="h-64 rounded-xl lg:col-span-2" />
        <Skeleton className="h-64 rounded-xl" />
      </div>
      <Skeleton className="h-64 rounded-xl" />
    </div>
  );
}
