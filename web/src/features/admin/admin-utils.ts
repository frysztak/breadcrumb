import type { inferOutput } from "@trpc/tanstack-react-query";

import { api } from "@/trpc/client";

export type AdminUser = inferOutput<
  typeof api.admin.users.list
>["items"][number];
export type AdminJob = inferOutput<typeof api.admin.jobs.list>["items"][number];
export type AdminJobDetail = inferOutput<typeof api.admin.jobs.byId>;
export type AdminToken = inferOutput<
  typeof api.admin.tokens.list
>["items"][number];
export type AdminHealth = inferOutput<typeof api.admin.jobs.health>;

export type AdminJobStatus = AdminJob["status"];

const STATUS_LABEL_KEYS: Record<AdminJobStatus, string> = {
  queued: "admin:jobs.status.queued",
  running: "admin:jobs.status.running",
  needs_review: "admin:jobs.status.needsReview",
  failed: "admin:jobs.status.failed",
  done: "admin:jobs.status.done",
  duplicate: "admin:jobs.status.duplicate",
};

const STEP_LABEL_KEYS: Record<string, string> = {
  ingest: "admin:jobs.step.ingest",
  fetch: "admin:jobs.step.fetch",
  video_fetch: "admin:jobs.step.videoFetch",
  transcribe: "admin:jobs.step.transcribe",
  structure: "admin:jobs.step.structure",
  vision_extract: "admin:jobs.step.visionExtract",
  translate: "admin:jobs.step.translate",
  parse_ingredients: "admin:jobs.step.parseIngredients",
  match_foods: "admin:jobs.step.matchFoods",
  suggest_tags: "admin:jobs.step.suggestTags",
  embed: "admin:jobs.step.embed",
  dedupe: "admin:jobs.step.dedupe",
};

export function statusLabelKey(status: AdminJobStatus): string {
  return STATUS_LABEL_KEYS[status];
}

export function stepLabelKey(step: string | null): string {
  return step === null
    ? "admin:jobs.step.waiting"
    : (STEP_LABEL_KEYS[step] ?? "admin:jobs.step.waiting");
}

export function statusVariant(
  status: AdminJobStatus,
  wedged = false,
): "neutral" | "info" | "primary" | "danger" | "success" | "warning" {
  if (wedged) return "warning";
  switch (status) {
    case "queued":
      return "neutral";
    case "running":
      return "info";
    case "needs_review":
      return "primary";
    case "failed":
      return "danger";
    case "done":
      return "success";
    case "duplicate":
      return "neutral";
  }
}

export function inputLabelKey(inputKind: AdminJob["inputKind"]): string {
  switch (inputKind) {
    case "url":
      return "admin:jobs.input.url";
    case "image":
      return "admin:jobs.input.image";
    case "text":
      return "admin:jobs.input.text";
    case "video":
      return "admin:jobs.input.video";
  }
}

export function inputRefLabel(
  inputKind: AdminJob["inputKind"],
  inputRef: string | null,
): string {
  if (inputRef !== null && inputRef !== "") return inputRef;
  switch (inputKind) {
    case "image":
      return "admin:jobs.input.image";
    case "text":
      return "admin:jobs.input.text";
    case "video":
      return "admin:jobs.input.video";
    case "url":
      return "admin:jobs.input.url";
  }
}

export function formatMicros(value: number, locale: string): string {
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  }).format(value / 1_000_000);
}

export function formatCount(value: number, locale: string): string {
  return new Intl.NumberFormat(locale).format(value);
}

export function errorCode(error: unknown): string | null {
  const data = (
    error as {
      data?: { appCode?: string; code?: string };
    }
  )?.data;
  return data?.appCode ?? data?.code ?? null;
}
