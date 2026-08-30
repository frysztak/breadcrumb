import { LoaderCircle, LockKeyholeOpen } from "lucide-react";
import { useTranslation } from "react-i18next";

import { formatMicros, type AdminHealth } from "./admin-utils";
import { formatRelativeTime } from "@/shared/lib/relative-time";
import { Button } from "@/shared/components/ui/button";
import { Skeleton } from "@/shared/components/ui/skeleton";

export function JobsHealthStrip({
  health,
  isLoading,
  isError,
  isReleasing,
  onFilter,
  onReleaseStaleLocks,
  onRetry,
}: {
  health: AdminHealth | undefined;
  isLoading: boolean;
  isError: boolean;
  isReleasing: boolean;
  onFilter: (status: "queued" | "running" | "failed" | "needs_review") => void;
  onReleaseStaleLocks: () => void;
  onRetry: () => void;
}) {
  const { t, i18n } = useTranslation();

  if (isError) {
    return (
      <div
        role="alert"
        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-border bg-card p-4"
      >
        <p className="text-sm text-muted-foreground">
          {t("admin:jobs.health.unavailable")}
        </p>
        <Button type="button" size="sm" variant="outline" onClick={onRetry}>
          {t("common:retry")}
        </Button>
      </div>
    );
  }

  if (isLoading || health === undefined) {
    return <HealthStripSkeleton />;
  }

  const oldestAge = health.oldestQueuedAt
    ? formatRelativeTime(health.oldestQueuedAt, i18n.language)
    : null;
  const oldestDetail = oldestAge
    ? t("admin:jobs.health.oldestAge", { age: oldestAge })
    : t("admin:jobs.health.none");

  return (
    <section
      aria-label={t("admin:jobs.health.title")}
      className="flex flex-col gap-3 rounded-xl border border-border bg-card p-3"
    >
      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-border bg-border sm:grid-cols-3 lg:grid-cols-6">
        <HealthMetric
          label={t("admin:jobs.health.running")}
          value={health.running}
          onClick={() => onFilter("running")}
        />
        <HealthMetric
          label={t("admin:jobs.health.queued")}
          value={health.queued}
          detail={oldestDetail}
          onClick={() => onFilter("queued")}
          loud={oldestAge !== null}
        />
        <HealthMetric
          label={t("admin:jobs.health.failed24h")}
          value={health.failed24h}
          onClick={() => onFilter("failed")}
          loud={health.failed24h > 0}
          danger={health.failed24h > 0}
        />
        <HealthMetric
          label={t("admin:jobs.health.needsReview")}
          value={health.needsReview}
          onClick={() => onFilter("needs_review")}
        />
        <HealthMetric
          label={t("admin:jobs.health.staleLocks")}
          value={health.staleLocks}
          detail={
            health.staleLocks > 0
              ? t("admin:jobs.health.staleLocksFound")
              : t("admin:jobs.health.none")
          }
          loud={health.staleLocks > 0}
          warning={health.staleLocks > 0}
          onClick={() => onFilter("running")}
        />
        <HealthMetric
          label={t("admin:jobs.health.aiSpend")}
          value={
            health.aiSpendMicros24h === null
              ? "—"
              : formatMicros(health.aiSpendMicros24h, i18n.language)
          }
          valueIsText
          detail={
            health.aiSpendMicros24h === null
              ? t("admin:jobs.health.costUnavailable")
              : t("admin:jobs.health.last24h")
          }
        />
      </div>
      {health.staleLocks > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 px-1">
          <p className="text-xs text-(--honey-300)">
            {t("admin:jobs.health.staleLocksHint", {
              count: health.staleLocks,
            })}
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={isReleasing}
            onClick={onReleaseStaleLocks}
          >
            {isReleasing ? (
              <LoaderCircle data-icon="inline-start" className="animate-spin" />
            ) : (
              <LockKeyholeOpen data-icon="inline-start" />
            )}
            {isReleasing
              ? t("admin:jobs.health.releasing")
              : t("admin:jobs.health.release")}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

function HealthMetric({
  label,
  value,
  detail,
  onClick,
  loud = false,
  danger = false,
  warning = false,
  valueIsText = false,
}: {
  label: string;
  value: number | string;
  detail?: string;
  onClick?: () => void;
  loud?: boolean;
  danger?: boolean;
  warning?: boolean;
  valueIsText?: boolean;
}) {
  const content = (
    <span className="flex min-w-0 flex-col gap-1 px-3 py-2.5 text-left">
      <span className="truncate text-[11px] text-muted-foreground">
        {label}
      </span>
      <span
        className={
          valueIsText
            ? "truncate font-mono text-sm font-medium text-foreground"
            : `font-mono text-xl font-medium ${
                danger
                  ? "text-destructive"
                  : warning
                    ? "text-(--honey-300)"
                    : loud
                      ? "text-foreground"
                      : "text-foreground"
              }`
        }
      >
        {value}
      </span>
      {detail ? (
        <span className="truncate text-[10px] text-muted-foreground">
          {detail}
        </span>
      ) : null}
    </span>
  );

  if (onClick === undefined) return <div className="bg-card">{content}</div>;
  return (
    <button
      type="button"
      className="bg-card text-left transition-colors hover:bg-muted focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      onClick={onClick}
    >
      {content}
    </button>
  );
}

function HealthStripSkeleton() {
  return (
    <div
      role="status"
      className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-border bg-border sm:grid-cols-3 lg:grid-cols-6"
    >
      {Array.from({ length: 6 }, (_, index) => (
        <div key={index} className="flex flex-col gap-2 bg-card px-3 py-3">
          <Skeleton className="h-3 w-16" />
          <Skeleton className="h-6 w-10" />
        </div>
      ))}
    </div>
  );
}
