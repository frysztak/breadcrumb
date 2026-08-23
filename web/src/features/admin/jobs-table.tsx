import * as React from "react";
import { useTranslation } from "react-i18next";
import {
  Camera,
  Check,
  ExternalLink,
  FileText,
  Film,
  Link2,
  RefreshCw,
} from "lucide-react";

import { parseUserMessage, userMessageText } from "@/i18n/user-message";
import { createdByLabel } from "@/features/import-inbox";
import { useRelativeTime } from "@/shared/lib/relative-time";
import { Badge } from "@/shared/components/ui/badge";
import { Button } from "@/shared/components/ui/button";
import { Checkbox } from "@/shared/components/ui/checkbox";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/shared/components/ui/empty";
import { Skeleton } from "@/shared/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/components/ui/table";

import {
  inputRefLabel,
  statusLabelKey,
  statusVariant,
  stepLabelKey,
  type AdminJob,
} from "./admin-utils";

export function JobsTable({
  jobs,
  filtered = false,
  selectedIds,
  onToggle,
  onToggleAll,
  onOpen,
  onRetry,
}: {
  jobs: AdminJob[];
  filtered?: boolean;
  selectedIds: Set<string>;
  onToggle: (id: string, checked: boolean) => void;
  onToggleAll: (checked: boolean) => void;
  onOpen: (id: string) => void;
  onRetry: (id: string) => void;
}) {
  const { t } = useTranslation();
  const failedJobs = jobs.filter((job) => job.status === "failed");
  const allFailedSelected =
    failedJobs.length > 0 && failedJobs.every((job) => selectedIds.has(job.id));

  if (jobs.length === 0) {
    return (
      <Empty className="min-h-72 border border-dashed bg-card">
        <EmptyMedia
          variant="default"
          className="size-13 rounded-full border border-border bg-muted text-primary"
        >
          <Check />
        </EmptyMedia>
        <EmptyHeader>
          <EmptyTitle className="font-display text-xl font-medium">
            {t(
              filtered ? "admin:jobs.noMatchesTitle" : "admin:jobs.emptyTitle",
            )}
          </EmptyTitle>
          <EmptyDescription className="max-w-[48ch]">
            {t(filtered ? "admin:jobs.noMatches" : "admin:jobs.empty")}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <>
      <div className="hidden overflow-hidden rounded-xl border border-border bg-card md:block">
        <Table className="table-fixed">
          <TableHeader>
            <TableRow className="bg-muted/40 hover:bg-muted/40">
              <TableHead className="w-10">
                {failedJobs.length > 0 ? (
                  <Checkbox
                    checked={allFailedSelected}
                    onCheckedChange={(checked) => onToggleAll(checked === true)}
                    aria-label={t("admin:jobs.selectAllFailed")}
                  />
                ) : null}
              </TableHead>
              <TableHead className="w-[42%]">
                {t("admin:jobs.columns.input")}
              </TableHead>
              <TableHead className="w-32">
                {t("admin:jobs.columns.owner")}
              </TableHead>
              <TableHead className="w-36">
                {t("admin:jobs.columns.status")}
              </TableHead>
              <TableHead className="w-32">
                {t("admin:jobs.columns.step")}
              </TableHead>
              <TableHead className="w-16">
                {t("admin:jobs.columns.attempts")}
              </TableHead>
              <TableHead className="w-28">
                {t("admin:jobs.columns.age")}
              </TableHead>
              <TableHead className="w-28">
                <span className="sr-only">
                  {t("admin:jobs.columns.actions")}
                </span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {jobs.map((job) => (
              <JobRow
                key={job.id}
                job={job}
                selected={selectedIds.has(job.id)}
                onToggle={onToggle}
                onOpen={onOpen}
                onRetry={onRetry}
              />
            ))}
          </TableBody>
        </Table>
      </div>
      <div className="flex flex-col gap-2 md:hidden">
        {jobs.map((job) => (
          <JobCard
            key={job.id}
            job={job}
            selected={selectedIds.has(job.id)}
            onToggle={onToggle}
            onOpen={onOpen}
            onRetry={onRetry}
          />
        ))}
      </div>
    </>
  );
}

function JobRow({
  job,
  selected,
  onToggle,
  onOpen,
  onRetry,
}: {
  job: AdminJob;
  selected: boolean;
  onToggle: (id: string, checked: boolean) => void;
  onOpen: (id: string) => void;
  onRetry: (id: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const age = useRelativeTime(job.updatedAt, i18n.language);
  const source = inputRefLabel(job.inputKind, job.inputRef);
  const owner =
    createdByLabel(job.createdBy, t) ?? t("admin:jobs.unknownOwner");
  const error = parseUserMessage(job.lastError);
  return (
    <TableRow className={job.wedged ? "bg-(--warning-soft)" : undefined}>
      <TableCell>
        {job.status === "failed" ? (
          <Checkbox
            checked={selected}
            onCheckedChange={(checked) => onToggle(job.id, checked === true)}
            aria-label={t("admin:jobs.selectJob", { source })}
          />
        ) : null}
      </TableCell>
      <TableCell className="w-[42%] max-w-0 whitespace-normal">
        <button
          type="button"
          className="flex w-full min-w-0 items-center gap-2 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          onClick={() => onOpen(job.id)}
        >
          <InputIcon kind={job.inputKind} />
          <span className="w-full min-w-0 flex-1 whitespace-normal break-words">
            <span
              className={`block whitespace-normal break-words ${job.inputKind === "url" ? "font-mono text-xs" : "text-sm"}`}
            >
              {source}
            </span>
            {error ? (
              <span className="block whitespace-normal break-words text-xs text-destructive">
                {userMessageText(error)}
              </span>
            ) : null}
          </span>
        </button>
      </TableCell>
      <TableCell className="max-w-32 truncate text-sm text-muted-foreground">
        {owner}
      </TableCell>
      <TableCell>
        <StatusBadge job={job} />
      </TableCell>
      <TableCell className="text-sm text-muted-foreground">
        {t(stepLabelKey(job.step))}
      </TableCell>
      <TableCell className="font-mono text-xs text-muted-foreground">
        {job.attempts}
      </TableCell>
      <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
        {age}
      </TableCell>
      <TableCell>
        <div className="flex items-center justify-end gap-1">
          {job.status === "failed" ? (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => onRetry(job.id)}
            >
              <RefreshCw data-icon="inline-start" />
              {t("admin:jobs.retry")}
            </Button>
          ) : null}
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={t("admin:jobs.open")}
            title={t("admin:jobs.open")}
            onClick={() => onOpen(job.id)}
          >
            <ExternalLink />
          </Button>
        </div>
      </TableCell>
    </TableRow>
  );
}

function JobCard({
  job,
  selected,
  onToggle,
  onOpen,
  onRetry,
}: {
  job: AdminJob;
  selected: boolean;
  onToggle: (id: string, checked: boolean) => void;
  onOpen: (id: string) => void;
  onRetry: (id: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const age = useRelativeTime(job.updatedAt, i18n.language);
  const source = inputRefLabel(job.inputKind, job.inputRef);
  const owner =
    createdByLabel(job.createdBy, t) ?? t("admin:jobs.unknownOwner");
  return (
    <article
      className={`flex flex-col gap-3 rounded-xl border border-border bg-card p-3 ${job.wedged ? "border-(--warning-soft-border) bg-(--warning-soft)" : ""}`}
    >
      <div className="flex items-start gap-2">
        {job.status === "failed" ? (
          <Checkbox
            checked={selected}
            onCheckedChange={(checked) => onToggle(job.id, checked === true)}
            aria-label={t("admin:jobs.selectJob", { source })}
          />
        ) : null}
        <button
          type="button"
          className="flex min-w-0 flex-1 items-start gap-2 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          onClick={() => onOpen(job.id)}
        >
          <InputIcon kind={job.inputKind} />
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium">{source}</span>
            <span className="mt-0.5 block truncate text-xs text-muted-foreground">
              {owner}
            </span>
          </span>
        </button>
        <StatusBadge job={job} />
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border pt-2 text-xs text-muted-foreground">
        <span>
          {t("admin:jobs.columns.step")}: {t(stepLabelKey(job.step))}
        </span>
        <span>
          {t("admin:jobs.columns.attempts")}: {job.attempts}
        </span>
        <span>{age}</span>
      </div>
      <div className="flex items-center justify-end gap-2">
        {job.status === "failed" ? (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => onRetry(job.id)}
          >
            <RefreshCw data-icon="inline-start" />
            {t("admin:jobs.retry")}
          </Button>
        ) : null}
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => onOpen(job.id)}
        >
          {t("admin:jobs.open")}
        </Button>
      </div>
    </article>
  );
}

function InputIcon({ kind }: { kind: AdminJob["inputKind"] }) {
  const Icon =
    kind === "url"
      ? Link2
      : kind === "image"
        ? Camera
        : kind === "video"
          ? Film
          : FileText;
  return (
    <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
      <Icon aria-hidden="true" />
    </span>
  );
}

function StatusBadge({ job }: { job: AdminJob }) {
  const { t } = useTranslation();
  return (
    <Badge variant={statusVariant(job.status, job.wedged)}>
      {job.wedged
        ? t("admin:jobs.status.wedged")
        : t(statusLabelKey(job.status))}
      {job.dismissedAt !== null ? (
        <span className="ml-1 opacity-70">
          <span aria-hidden="true">{String.fromCharCode(183)}</span>{" "}
          {t("admin:jobs.dismissed")}
        </span>
      ) : null}
    </Badge>
  );
}

export function JobsTableSkeleton() {
  return (
    <div
      role="status"
      className="overflow-hidden rounded-xl border border-border bg-card"
    >
      <div className="hidden md:flex md:flex-col">
        {Array.from({ length: 8 }, (_, index) => (
          <div
            key={index}
            className="flex items-center gap-4 border-b border-border px-4 py-3 last:border-0"
          >
            <Skeleton className="size-4" />
            <Skeleton className="h-4 w-52" />
            <Skeleton className="h-4 w-20" />
            <Skeleton className="h-5 w-20 rounded-full" />
            <Skeleton className="h-4 w-24" />
            <Skeleton className="ml-auto h-7 w-16" />
          </div>
        ))}
      </div>
      <div className="flex flex-col gap-2 p-2 md:hidden">
        {Array.from({ length: 5 }, (_, index) => (
          <div
            key={index}
            className="flex flex-col gap-3 rounded-lg border border-border p-3"
          >
            <Skeleton className="h-5 w-3/4" />
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="h-7 w-20 self-end" />
          </div>
        ))}
      </div>
    </div>
  );
}
