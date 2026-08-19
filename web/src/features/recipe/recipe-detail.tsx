import * as React from "react";
import { useTranslation } from "react-i18next";
import {
  Archive,
  ExternalLink,
  Image,
  LoaderCircle,
  Pencil,
  Printer,
  Trash2,
} from "lucide-react";

import type { UnitOption } from "@/features/recipe/ingredient-row-editor";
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
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/shared/components/ui/tabs";
import { contiguousSectionRuns, normaliseSection } from "./recipe-document";
import type { RecipeRecord } from "./recipe-editor";

export function RecipeDetail({
  recipe,
  units,
  canDelete,
  onEdit,
  onArchive,
  onDelete,
}: {
  recipe: RecipeRecord;
  units: UnitOption[];
  canDelete: boolean;
  onEdit: () => void;
  onArchive: () => Promise<void>;
  onDelete: () => Promise<void>;
}) {
  const { t, i18n } = useTranslation();
  const [checkedIngredients, setCheckedIngredients] = React.useState<
    Set<string>
  >(() => new Set());
  const [checkedSteps, setCheckedSteps] = React.useState<Set<string>>(
    () => new Set(),
  );
  const [selectedImageId, setSelectedImageId] = React.useState<string | null>(
    recipe.mainImageId,
  );
  const [isArchiving, setIsArchiving] = React.useState(false);
  const [deleteOpen, setDeleteOpen] = React.useState(false);
  const [isDeleting, setIsDeleting] = React.useState(false);
  const primaryImage =
    recipe.images.find((image) => image.id === selectedImageId) ??
    recipe.images.find((image) => image.id === recipe.mainImageId) ??
    recipe.images[0];
  const unitNames = new Map(units.map((unit) => [unit.code, unit.displayName]));
  const byline = recipe.importedByDisplayName ?? recipe.authorDisplayName;

  const toggleIngredient = (id: string) =>
    setCheckedIngredients((current) => toggleSet(current, id));
  const toggleStep = (id: string) =>
    setCheckedSteps((current) => toggleSet(current, id));
  const archive = async () => {
    if (isArchiving) return;
    setIsArchiving(true);
    try {
      await onArchive();
    } catch {
      // The route container already presents the translated failure toast.
    } finally {
      setIsArchiving(false);
    }
  };
  const deleteRecipe = async () => {
    if (isDeleting) return;
    setIsDeleting(true);
    try {
      await onDelete();
    } catch {
      // The route container already presents the translated failure toast.
    } finally {
      setIsDeleting(false);
    }
  };

  const ingredients = (
    <IngredientList
      recipe={recipe}
      unitNames={unitNames}
      checked={checkedIngredients}
      onToggle={toggleIngredient}
    />
  );
  const steps = (
    <StepList recipe={recipe} checked={checkedSteps} onToggle={toggleStep} />
  );
  const notes = <Notes notes={recipe.notes} />;
  const source = <SourceAttribution source={recipe.sources[0]} />;

  return (
    <article className="recipe-print-root mx-auto max-w-(--content-max) px-4 pt-6 pb-10 md:px-6 md:pt-8">
      <div
        data-print-chrome
        className="mb-4 flex flex-wrap items-center justify-end gap-2"
      >
        <Button type="button" variant="secondary" size="sm" onClick={onEdit}>
          <Pencil data-icon="inline-start" />
          {t("recipe:detail.edit")}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={isArchiving}
          onClick={() => void archive()}
        >
          {isArchiving ? (
            <LoaderCircle data-icon="inline-start" className="animate-spin" />
          ) : (
            <Archive data-icon="inline-start" />
          )}
          {t(
            recipe.archivedAt === null
              ? "recipe:detail.archive"
              : "recipe:detail.unarchive",
          )}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => window.print()}
        >
          <Printer data-icon="inline-start" />
          {t("recipe:detail.print")}
        </Button>
        {canDelete ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setDeleteOpen(true)}
          >
            <Trash2 data-icon="inline-start" />
            {t("recipe:detail.delete")}
          </Button>
        ) : null}
      </div>

      <Hero image={primaryImage} title={recipe.title} />
      {recipe.images.length > 1 ? (
        <div data-print-chrome className="mt-3 flex gap-2 overflow-x-auto pb-1">
          {recipe.images.map((image, index) => (
            <Button
              key={image.id}
              type="button"
              variant="ghost"
              size="icon-lg"
              className="h-16 w-20 shrink-0 overflow-hidden rounded-lg border p-0"
              aria-label={t("recipe:detail.galleryImage", { count: index + 1 })}
              onClick={() => setSelectedImageId(image.id)}
            >
              <img
                src={image.thumbUrl ?? image.url}
                alt=""
                className="size-full object-cover"
              />
            </Button>
          ))}
        </div>
      ) : null}

      <header className="mt-6 flex flex-col gap-4 border-b pb-6 md:flex-row md:items-end md:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-display text-4xl font-medium tracking-tight text-foreground">
              {recipe.title}
            </h1>
            {recipe.state === "draft" ? (
              <Badge variant="secondary">{t("recipe:detail.draft")}</Badge>
            ) : null}
            {recipe.archivedAt !== null ? (
              <Badge variant="outline">{t("recipe:detail.archived")}</Badge>
            ) : null}
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
            <span>
              {t("recipe:detail.servings", { count: recipe.servings ?? "—" })}
            </span>
            <span aria-hidden="true">{"·"}</span>
            <span>
              {t("recipe:detail.ingredientCount", {
                count: recipe.ingredientLines.length,
              })}
            </span>
            {recipe.sources[0]?.url ? (
              <>
                <span aria-hidden="true">{"·"}</span>
                <a
                  href={recipe.sources[0].url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-primary hover:underline"
                >
                  {sourceHost(recipe.sources[0].url)}
                  <ExternalLink className="size-3" />
                </a>
              </>
            ) : null}
          </div>
          {recipe.tags.length > 0 ? (
            <div className="mt-3 flex flex-wrap gap-2">
              {recipe.tags.map((tag) => (
                <Badge key={tag.id} variant="outline">
                  {tag.name}
                </Badge>
              ))}
            </div>
          ) : null}
        </div>
        <div className="flex flex-col gap-2 text-sm text-muted-foreground md:items-end">
          <span>
            {byline === null
              ? t("recipe:detail.added", {
                  time: relativeDate(recipe.createdAt, i18n.language, t),
                })
              : t("recipe:detail.addedBy", {
                  time: relativeDate(recipe.createdAt, i18n.language, t),
                  name: byline,
                })}
          </span>
          <WakeLockToggle />
        </div>
      </header>

      <div className="recipe-print-grid mt-6 hidden gap-8 md:grid md:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]">
        <section>
          <SectionHeading>{t("recipe:detail.ingredients")}</SectionHeading>
          {ingredients}
          <p className="mt-4 text-xs text-muted-foreground">
            {t("recipe:detail.quantitiesAsWritten")}
          </p>
        </section>
        <section>
          <SectionHeading>{t("recipe:detail.steps")}</SectionHeading>
          {steps}
        </section>
      </div>

      <div className="mt-6 md:hidden">
        <Tabs defaultValue="ingredients">
          <TabsList className="w-full">
            <TabsTrigger value="ingredients">
              {t("recipe:detail.ingredients")}
            </TabsTrigger>
            <TabsTrigger value="steps">{t("recipe:detail.steps")}</TabsTrigger>
            <TabsTrigger value="notes">{t("recipe:detail.notes")}</TabsTrigger>
            <TabsTrigger value="source">
              {t("recipe:detail.source")}
            </TabsTrigger>
          </TabsList>
          <TabsContent value="ingredients" className="mt-4">
            {ingredients}
          </TabsContent>
          <TabsContent value="steps" className="mt-4">
            {steps}
          </TabsContent>
          <TabsContent value="notes" className="mt-4">
            {notes}
          </TabsContent>
          <TabsContent value="source" className="mt-4">
            {source}
          </TabsContent>
        </Tabs>
      </div>

      <div className="mt-8 hidden grid-cols-1 gap-8 border-t pt-6 md:grid md:grid-cols-2">
        <section>
          <SectionHeading>{t("recipe:detail.notes")}</SectionHeading>
          {notes}
        </section>
        <section>
          <SectionHeading>{t("recipe:detail.source")}</SectionHeading>
          {source}
        </section>
      </div>

      <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("recipe:detail.deleteDialog.title")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("recipe:detail.deleteDialog.description", {
                title: recipe.title,
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isDeleting}>
              {t("recipe:detail.deleteDialog.cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={isDeleting}
              onClick={() => void deleteRecipe()}
            >
              {isDeleting ? (
                <LoaderCircle
                  data-icon="inline-start"
                  className="animate-spin"
                />
              ) : (
                <Trash2 data-icon="inline-start" />
              )}
              {t("recipe:detail.deleteDialog.confirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </article>
  );
}

function Hero({
  image,
  title,
}: {
  image: RecipeRecord["images"][number] | undefined;
  title: string;
}) {
  const { t } = useTranslation();
  if (image === undefined) {
    return (
      <div className="recipe-print-hero flex h-48 items-center justify-center rounded-2xl border bg-muted text-muted-foreground md:h-64">
        <Image className="size-8" />
        <span className="sr-only">{t("recipe:detail.noImage")}</span>
      </div>
    );
  }
  return (
    <img
      className="recipe-print-hero h-48 w-full rounded-2xl border object-cover md:h-64"
      src={image.url}
      alt={title}
    />
  );
}

function IngredientList({
  recipe,
  unitNames,
  checked,
  onToggle,
}: {
  recipe: RecipeRecord;
  unitNames: Map<string, string>;
  checked: Set<string>;
  onToggle: (id: string) => void;
}) {
  const { t } = useTranslation();
  const runs = contiguousSectionRuns(recipe.ingredientLines);
  if (runs.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">{t("recipe:detail.none")}</p>
    );
  }

  const renderLine = (line: RecipeRecord["ingredientLines"][number]) => {
    const isChecked = checked.has(line.id);
    const food = line.foodName ?? line.rawText;
    return (
      <li key={line.id} className="flex gap-2 p-3">
        <input
          type="checkbox"
          checked={isChecked}
          aria-label={t("recipe:detail.checkIngredient", { name: food })}
          className="mt-1 size-4 shrink-0 accent-primary"
          onChange={() => onToggle(line.id)}
        />
        <div
          className={`min-w-0 flex-1 ${
            isChecked ? "text-muted-foreground line-through" : ""
          }`}
        >
          <div className="grid grid-cols-[minmax(2rem,auto)_minmax(2.75rem,auto)_minmax(0,1fr)] gap-x-2 text-sm">
            <span className="font-mono text-muted-foreground">
              {quantity(line.quantityMin, line.quantityMax, line.quantityRaw)}
            </span>
            <span className="font-mono text-muted-foreground">
              {line.unit === null
                ? "—"
                : (unitNames.get(line.unit) ?? line.unit)}
            </span>
            <span className="min-w-0 break-words text-foreground">{food}</span>
          </div>
          {line.prepNote ? (
            <p className="mt-1 text-sm text-muted-foreground">
              {line.prepNote}
            </p>
          ) : null}
          {line.matchState !== "matched" ? (
            <Badge variant="outline" className="mt-2">
              {t("recipe:detail.unmatched")}
            </Badge>
          ) : null}
        </div>
      </li>
    );
  };
  const renderList = (items: RecipeRecord["ingredientLines"]) => (
    <ul className="divide-y rounded-xl border bg-card">
      {items.map(renderLine)}
    </ul>
  );

  if (runs.length === 1 && runs[0]!.section === null) {
    return renderList(runs[0]!.items);
  }
  return (
    <div className="flex flex-col gap-4">
      {runs.map((run) => (
        <div
          key={`ingredient-run-${run.start}`}
          className="recipe-print-section break-inside-avoid"
        >
          {normaliseSection(run.section) !== null ? (
            <h3 className="recipe-print-section-heading mb-2 text-sm font-semibold text-foreground">
              {normaliseSection(run.section)}
            </h3>
          ) : null}
          {renderList(run.items)}
        </div>
      ))}
    </div>
  );
}

function StepList({
  recipe,
  checked,
  onToggle,
}: {
  recipe: RecipeRecord;
  checked: Set<string>;
  onToggle: (id: string) => void;
}) {
  const { t } = useTranslation();
  const runs = contiguousSectionRuns(recipe.steps);
  if (runs.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">{t("recipe:detail.none")}</p>
    );
  }

  const renderStep = (step: RecipeRecord["steps"][number], index: number) => {
    const isChecked = checked.has(step.id);
    return (
      <li key={step.id} className="flex gap-3 rounded-xl border bg-card p-4">
        <input
          type="checkbox"
          checked={isChecked}
          aria-label={t("recipe:detail.checkStep", { count: index + 1 })}
          className="mt-1 size-4 shrink-0 accent-primary"
          onChange={() => onToggle(step.id)}
        />
        <span className="flex size-6 shrink-0 items-center justify-center rounded-full border font-mono text-xs text-muted-foreground">
          {index + 1}
        </span>
        <p
          className={`text-lg leading-8 text-foreground ${
            isChecked ? "text-muted-foreground line-through" : ""
          }`}
        >
          {step.text}
        </p>
      </li>
    );
  };
  const renderList = (items: RecipeRecord["steps"], start: number) => (
    <ol className="flex flex-col gap-3">
      {items.map((step, index) => renderStep(step, start + index))}
    </ol>
  );

  if (runs.length === 1 && runs[0]!.section === null) {
    return renderList(runs[0]!.items, 0);
  }
  return (
    <div className="flex flex-col gap-4">
      {runs.map((run) => (
        <div
          key={`step-run-${run.start}`}
          className="recipe-print-section break-inside-avoid"
        >
          {normaliseSection(run.section) !== null ? (
            <h3 className="recipe-print-section-heading mb-2 text-sm font-semibold text-foreground">
              {normaliseSection(run.section)}
            </h3>
          ) : null}
          {renderList(run.items, run.start)}
        </div>
      ))}
    </div>
  );
}

function Notes({ notes }: { notes: string | null }) {
  const { t } = useTranslation();
  return notes === null || notes === "" ? (
    <p className="text-sm text-muted-foreground">{t("recipe:detail.none")}</p>
  ) : (
    <p className="whitespace-pre-wrap text-sm leading-6 text-foreground">
      {notes}
    </p>
  );
}

function SourceAttribution({
  source,
}: {
  source: RecipeRecord["sources"][number] | undefined;
}) {
  const { t } = useTranslation();
  if (source === undefined) {
    return (
      <p className="text-sm text-muted-foreground">
        {t("recipe:detail.noSource")}
      </p>
    );
  }
  if (source.url !== null) {
    return (
      <div className="flex flex-col gap-3">
        <a
          href={source.url}
          target="_blank"
          rel="noreferrer"
          className="inline-flex w-fit items-center gap-2 text-sm text-primary hover:underline"
        >
          <ExternalLink className="size-4" />
          {t("recipe:detail.openSource")}
        </a>
        {source.readerText ? (
          <details className="rounded-xl border bg-card p-3 text-sm">
            <summary className="cursor-pointer font-medium text-foreground">
              {t("recipe:detail.readerText")}
            </summary>
            <p className="mt-3 whitespace-pre-wrap leading-6 text-muted-foreground">
              {source.readerText}
            </p>
          </details>
        ) : null}
      </div>
    );
  }
  if (source.blobId !== null) {
    return (
      <div className="flex flex-col gap-3">
        <p className="text-sm text-muted-foreground">
          {t("recipe:detail.fromPhoto")}
        </p>
        <img
          src={`/api/blobs/${source.blobId}`}
          alt={t("recipe:detail.sourcePhoto")}
          className="max-h-96 max-w-full rounded-xl border object-contain"
        />
      </div>
    );
  }
  return (
    <p className="text-sm text-muted-foreground">
      {t("recipe:detail.noSource")}
    </p>
  );
}

function WakeLockToggle() {
  const { t } = useTranslation();
  const supported =
    typeof navigator !== "undefined" &&
    "wakeLock" in (navigator as Navigator & { wakeLock?: unknown });
  const [enabled, setEnabled] = React.useState(false);
  const sentinel = React.useRef<{ release: () => Promise<void> } | null>(null);

  React.useEffect(() => {
    if (!enabled || !supported) return;
    let disposed = false;
    const request = async () => {
      try {
        const wakeLock = (
          navigator as Navigator & {
            wakeLock?: {
              request: (type: "screen") => Promise<{
                release: () => Promise<void>;
              }>;
            };
          }
        ).wakeLock;
        const lock = await wakeLock?.request("screen");
        if (lock === undefined) return;
        if (disposed) {
          await lock.release();
        } else {
          sentinel.current = lock;
        }
      } catch {
        // Unsupported/denied wake locks never interrupt cooking.
      }
    };
    void request();
    return () => {
      disposed = true;
      const lock = sentinel.current;
      sentinel.current = null;
      if (lock !== null) void lock.release();
    };
  }, [enabled, supported]);

  if (!supported) return null;
  return (
    <label className="flex cursor-pointer items-center gap-2 text-sm text-foreground">
      <input
        type="checkbox"
        checked={enabled}
        className="size-4 accent-primary"
        onChange={(event) => setEnabled(event.target.checked)}
      />
      {t("recipe:detail.keepAwake")}
    </label>
  );
}

function SectionHeading({ children }: { children: React.ReactNode }) {
  return (
    <h2 className="mb-3 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
      {children}
    </h2>
  );
}

function toggleSet(current: Set<string>, id: string): Set<string> {
  const next = new Set(current);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

function quantity(
  min: string | null,
  max: string | null,
  raw: string | null,
): string {
  if (min !== null && max !== null && min !== max) return `${min}–${max}`;
  if (min !== null) return min;
  if (max !== null) return max;
  return raw ?? "—";
}

function sourceHost(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

function relativeDate(
  value: string | Date,
  language: string,
  t: (key: string, options?: Record<string, unknown>) => string,
): string {
  const days = Math.max(
    0,
    Math.floor((Date.now() - new Date(value).getTime()) / 86_400_000),
  );
  if (days === 0) return t("recipe:detail.today");
  return new Intl.RelativeTimeFormat(language, { numeric: "auto" }).format(
    -days,
    "day",
  );
}
