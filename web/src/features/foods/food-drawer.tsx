import * as React from "react";
import { useTranslation } from "react-i18next";
import { LoaderCircle, X } from "lucide-react";
import type { inferOutput } from "@trpc/tanstack-react-query";

import type { api } from "@/trpc/client";
import { Badge } from "@/shared/components/ui/badge";
import { Button } from "@/shared/components/ui/button";
import { Separator } from "@/shared/components/ui/separator";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/shared/components/ui/sheet";
import { formatDateTime } from "@/i18n/format";
import { dataStateBadgeVariant } from "./foods-table";

/** The foods.byId payload — the drawer renders it verbatim (aliases are a
 * match target and never a rendered name; the usage list links out). */
export type FoodDetailData = inferOutput<typeof api.foods.byId>;

export type FoodUsageItem = inferOutput<
  typeof api.foods.usage
>["items"][number];

export interface FoodDrawerProps {
  open: boolean;
  food: FoodDetailData | null | undefined;
  usage: FoodUsageItem[];
  usageHasMore: boolean;
  isFetchingUsage: boolean;
  onLoadMoreUsage: () => void;
  /** Navigate to a recipe (page wires the router; anchor href stays a real
   * link for middle-click/new-tab, like the library cards). */
  onOpenRecipe: (recipeId: string) => void;
  onClose: () => void;
}

/**
 * The food detail drawer (UI_DESIGN §9.3, breadcrumb-raz.26): aliases
 * (read-only — they are a match target and never a rendered name),
 * the usage list linking to recipes, data_state and created_at.
 * Presentational; the page owns foods.byId / foods.usage queries.
 */
export function FoodDrawer(props: FoodDrawerProps) {
  const { t } = useTranslation();
  const food = props.food;

  return (
    <Sheet
      open={props.open}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <SheetContent showCloseButton={false} className="w-full sm:max-w-md">
        <SheetHeader className="pr-10">
          <SheetTitle className="text-lg font-medium">
            {food?.displayName ?? "—"}
          </SheetTitle>
          <SheetDescription className="sr-only">
            {t("foods:details")}
          </SheetDescription>
        </SheetHeader>
        {/* The stock Sheet close button carries untranslated "Close" copy;
            render our own so the whole screen is localized (issue item 6). */}
        <SheetPrimitiveClose onClose={props.onClose} />

        {food === null || food === undefined ? (
          <p className="px-4 text-sm text-muted-foreground">
            {t("foods:noMatches")}
          </p>
        ) : (
          <div
            data-food-drawer-body
            className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 pb-6"
          >
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={dataStateBadgeVariant(food.dataState)}>
                {t(
                  food.dataState === "complete"
                    ? "foods:stateComplete"
                    : food.dataState === "partial"
                      ? "foods:statePartial"
                      : "foods:stateMissing",
                )}
              </Badge>
              <span className="font-mono text-xs tracking-wide text-muted-foreground uppercase">
                {food.language}
              </span>
              <span className="text-xs text-muted-foreground">
                {t("foods:drawer.createdAt", {
                  date: formatDateTime(food.createdAt, {
                    dateStyle: "medium",
                  }),
                })}
              </span>
            </div>

            <section className="flex flex-col gap-2">
              <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                {t("foods:drawer.aliasesTitle")}
              </h3>
              {food.aliases.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {t("foods:drawer.aliasesEmpty")}
                </p>
              ) : (
                <ul className="flex flex-wrap gap-1.5">
                  {food.aliases.map((alias) => (
                    <li
                      key={alias}
                      className="rounded-md border border-border bg-muted/40 px-2 py-0.5 font-mono text-xs text-muted-foreground"
                    >
                      {alias}
                    </li>
                  ))}
                </ul>
              )}
              <p className="text-xs text-muted-foreground/70">
                {t("foods:drawer.aliasesHint")}
              </p>
            </section>

            <Separator />

            <section className="flex flex-col gap-2">
              <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                {t("foods:drawer.usageTitle", { count: food.usageCount })}
              </h3>
              {props.usage.length === 0 && !props.isFetchingUsage ? (
                <p className="text-sm text-muted-foreground">
                  {t("foods:drawer.usageEmpty")}
                </p>
              ) : (
                <ul className="flex flex-col gap-1">
                  {props.usage.map((recipe) => (
                    <li key={recipe.id}>
                      <a
                        href={`/recipes/${recipe.id}`}
                        onClick={(event) => {
                          // Modified clicks (new tab, etc.) keep the native
                          // anchor behaviour; plain clicks go through the
                          // router so the SPA doesn't reload.
                          if (
                            event.button !== 0 ||
                            event.metaKey ||
                            event.ctrlKey ||
                            event.shiftKey ||
                            event.altKey
                          ) {
                            return;
                          }
                          event.preventDefault();
                          props.onOpenRecipe(recipe.id);
                        }}
                        className="flex items-baseline justify-between gap-3 rounded-md px-2 py-1.5 text-sm text-foreground underline-offset-4 outline-none hover:bg-muted hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
                      >
                        <span className="truncate">{recipe.title}</span>
                        <span className="shrink-0 font-mono text-xs text-muted-foreground uppercase">
                          {recipe.language}
                        </span>
                      </a>
                    </li>
                  ))}
                </ul>
              )}
              {props.isFetchingUsage ? (
                <div className="flex items-center gap-2 py-2 text-xs text-muted-foreground">
                  <LoaderCircle className="size-3.5 animate-spin" />
                  {t("foods:loading")}
                </div>
              ) : null}
              {props.usageHasMore ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="self-start"
                  disabled={props.isFetchingUsage}
                  onClick={props.onLoadMoreUsage}
                >
                  {t("foods:drawer.usageLoadMore")}
                </Button>
              ) : null}
            </section>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

function SheetPrimitiveClose({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      className="absolute top-3 right-3"
      aria-label={t("foods:drawer.close")}
      onClick={onClose}
    >
      <X />
    </Button>
  );
}
