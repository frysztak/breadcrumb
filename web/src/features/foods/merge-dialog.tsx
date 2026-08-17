import { useTranslation } from "react-i18next";
import { LoaderCircle } from "lucide-react";
import type { inferOutput } from "@trpc/tanstack-react-query";

import type { api } from "@/trpc/client";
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
import { Separator } from "@/shared/components/ui/separator";
import { Skeleton } from "@/shared/components/ui/skeleton";
import { cn } from "@/shared/lib/utils";

/** The mergePreview payload (foods.mergePreview), used verbatim by the dialog. */
export type MergePreview = inferOutput<typeof api.foods.mergePreview>;

export interface MergeConfirmDialogProps {
  open: boolean;
  /** Direction currently proposed; the page owns swap. */
  winnerName: string;
  loserName: string;
  preview: MergePreview | null | undefined;
  isFetching: boolean;
  hasError: boolean;
  isConfirming: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * The merge confirm dialog (UI_DESIGN §9.3, breadcrumb-raz.26) — the
 * destructive gate. Runs the SAME preconditions as foods.merge (the API
 * preview does), so a refusal here can never describe a merge the real
 * mutation would accept, and vice versa. Shows exactly what the issue
 * specifies: how many ingredient lines get repointed, which names become
 * aliases, and that the loser row is deleted. No undo is promised.
 */
export function MergeConfirmDialog(props: MergeConfirmDialogProps) {
  const { t } = useTranslation();
  const preview = props.preview;

  return (
    <AlertDialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open) props.onCancel();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("foods:mergeDialog.title")}</AlertDialogTitle>
          <AlertDialogDescription>
            {t("foods:mergeDialog.description", {
              loser: props.loserName,
              winner: props.winnerName,
            })}
          </AlertDialogDescription>
        </AlertDialogHeader>

        <div
          data-merge-preview
          className="flex flex-col gap-3 rounded-lg border border-border bg-muted/40 p-4 text-sm"
        >
          {props.hasError ? (
            <p className="text-destructive">
              {t("foods:mergeDialog.previewFailed")}
            </p>
          ) : props.isFetching || preview === null || preview === undefined ? (
            <MergePreviewSkeleton />
          ) : (
            <>
              <p className="flex items-center gap-2">
                <PreviewDot tone="lines" />
                {t("foods:mergeDialog.linesRepointed", {
                  count: preview.affectedLines,
                  winner: preview.winner.displayName,
                })}
              </p>
              <p className="flex items-center gap-2">
                <PreviewDot tone="aliases" />
                {t("foods:mergeDialog.rowDeleted", {
                  loser: preview.loser.displayName,
                })}
              </p>
              {preview.aliasesToCreate.length > 0 ? (
                <>
                  <Separator />
                  <p className="text-muted-foreground">
                    {t("foods:mergeDialog.aliases", {
                      winner: preview.winner.displayName,
                    })}
                  </p>
                  <ul className="flex flex-col gap-1">
                    {preview.aliasesToCreate.map((alias) => (
                      <li
                        key={alias}
                        className="truncate rounded bg-background px-2 py-1 font-mono text-xs"
                      >
                        {alias}
                      </li>
                    ))}
                  </ul>
                  <p className="text-xs text-muted-foreground/70">
                    {t("foods:mergeDialog.aliasesHint")}
                  </p>
                </>
              ) : (
                <p className="text-xs text-muted-foreground/70">
                  {t("foods:mergeDialog.noAliases")}
                </p>
              )}
            </>
          )}
        </div>

        <AlertDialogFooter>
          <AlertDialogCancel
            render={<Button variant="outline" />}
            disabled={props.isConfirming}
          >
            {t("foods:mergeDialog.cancel")}
          </AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={
              props.isConfirming ||
              props.hasError ||
              preview === null ||
              preview === undefined
            }
            onClick={props.onConfirm}
          >
            {props.isConfirming ? (
              <LoaderCircle data-icon="inline-start" className="animate-spin" />
            ) : null}
            {props.isConfirming
              ? t("foods:mergeDialog.confirming")
              : t("foods:mergeDialog.confirm")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** A small coloured dot that keys each preview line to its category. */
function PreviewDot({ tone }: { tone: "lines" | "aliases" }) {
  return (
    <span
      aria-hidden
      className={cn(
        "size-2 shrink-0 rounded-full",
        tone === "lines" ? "bg-primary" : "bg-destructive",
      )}
    />
  );
}

function MergePreviewSkeleton() {
  const { t } = useTranslation();
  return (
    <div role="status" className="flex flex-col gap-3">
      <span className="sr-only">{t("foods:loading")}</span>
      <Skeleton className="h-4 w-3/4" />
      <Skeleton className="h-4 w-1/2" />
    </div>
  );
}
