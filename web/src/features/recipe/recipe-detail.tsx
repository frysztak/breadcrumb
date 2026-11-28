import * as React from "react";
import { useTranslation } from "react-i18next";
import {
  Archive,
  ExternalLink,
  Image,
  LoaderCircle,
  MoreHorizontal,
  Pencil,
  Printer,
  Trash2,
  X,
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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/shared/components/ui/dropdown-menu";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/shared/components/ui/dialog";
import { PageActions } from "@/shared/components/page-actions";
import { useIsMobile } from "@/shared/hooks/use-mobile";
import { useRelativeDate } from "@/shared/lib/relative-time";
import { Switch } from "@/shared/components/ui/switch";
import { Tag, tagColor } from "@/shared/components/ui/tag";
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
  currentUserId,
  onEdit,
  onArchive,
  onDelete,
}: {
  recipe: RecipeRecord;
  units: UnitOption[];
  canDelete: boolean;
  currentUserId?: string | null;
  onEdit: () => void;
  onArchive: () => Promise<void>;
  onDelete: () => Promise<void>;
}) {
  const { t, i18n } = useTranslation();
  const isMobile = useIsMobile();
  // The method is a cursor, not a checklist: the DS StepList takes a single
  // `active` index and derives everything before it as done (screen 5a:
  // active 1, done [0]). Clicking a step moves the cursor there.
  const [currentStep, setCurrentStep] = React.useState(0);
  const [selectedImageId, setSelectedImageId] = React.useState<string | null>(
    recipe.mainImageId,
  );
  const [galleryImageId, setGalleryImageId] = React.useState<string | null>(
    recipe.mainImageId,
  );
  const [galleryOpen, setGalleryOpen] = React.useState(false);
  const [isArchiving, setIsArchiving] = React.useState(false);
  const [deleteOpen, setDeleteOpen] = React.useState(false);
  const [isDeleting, setIsDeleting] = React.useState(false);
  const primaryImage =
    recipe.images.find((image) => image.id === selectedImageId) ??
    recipe.images.find((image) => image.id === recipe.mainImageId) ??
    recipe.images[0];
  const galleryImage =
    recipe.images.find((image) => image.id === galleryImageId) ?? primaryImage;
  const unitNames = new Map(units.map((unit) => [unit.code, unit.displayName]));
  const bylineUserId = recipe.importedByUserId ?? recipe.authorUserId;
  const rawByline = recipe.importedByDisplayName ?? recipe.authorDisplayName;
  const byline =
    (currentUserId !== null &&
      currentUserId !== undefined &&
      bylineUserId === currentUserId) ||
    rawByline === "You"
      ? t("recipe:detail.you")
      : rawByline;
  const createdTime = useRelativeDate(recipe.createdAt, i18n.language);

  const openGallery = () => {
    if (primaryImage === undefined) return;
    setGalleryImageId(primaryImage.id);
    setGalleryOpen(true);
  };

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

  const ingredients = <IngredientList recipe={recipe} unitNames={unitNames} />;
  const steps = (
    <StepList recipe={recipe} current={currentStep} onSelect={setCurrentStep} />
  );
  const notes = <Notes notes={recipe.notes} />;
  const source = <SourceAttribution source={recipe.sources[0]} />;

  return (
    /* Screen 5a is a fixed-height surface: the page itself never scrolls,
       the two columns do. Only from md up — the phone layout (5c) is a
       normal scrolling document with tabs. */
    <article className="recipe-print-root flex flex-col md:min-h-0 md:flex-1 md:overflow-hidden">
      <title>{recipe.title}</title>
      {/* crumbsDetail (5a) is Library / All recipes / <recipe title>: the
          third level is this record, so the top bar can only get it here. */}
      <PageActions>
        {/* Icon-only below md so the top-bar title keeps its room. */}
        <Button
          type="button"
          variant="ghost"
          size={isMobile ? "icon-sm" : "sm"}
          onClick={onEdit}
          aria-label={isMobile ? t("recipe:detail.edit") : undefined}
        >
          {isMobile ? <Pencil /> : <Pencil data-icon="inline-start" />}
          {isMobile ? null : t("recipe:detail.edit")}
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={t("recipe:detail.more")}
              >
                <MoreHorizontal />
              </Button>
            }
          />
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              disabled={isArchiving}
              onClick={() => void archive()}
            >
              {isArchiving ? (
                <LoaderCircle className="animate-spin" />
              ) : (
                <Archive />
              )}
              {t(
                recipe.archivedAt === null
                  ? "recipe:detail.archive"
                  : "recipe:detail.unarchive",
              )}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => window.print()}>
              <Printer />
              {t("recipe:detail.print")}
            </DropdownMenuItem>
            {canDelete ? (
              <DropdownMenuItem
                variant="destructive"
                onClick={() => setDeleteOpen(true)}
              >
                <Trash2 />
                {t("recipe:detail.delete")}
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      </PageActions>

      {/* The gallery strip rides ON the hero rather than stacking above the
          header. 5a has no strip at all, and in the flow it cost ~88px of
          column height on any recipe with more than one photo — height the
          hero was already paying for. */}
      <div className="relative flex-none">
        <Hero
          image={primaryImage}
          title={recipe.title}
          onOpenGallery={openGallery}
        />
        {recipe.images.length > 1 ? (
          <div
            data-print-chrome
            className="absolute inset-x-0 bottom-2 flex gap-2 overflow-x-auto px-4 md:px-8"
          >
            {recipe.images.map((image, index) => (
              <Button
                key={image.id}
                type="button"
                variant="ghost"
                size="icon-lg"
                className={`h-12 w-16 shrink-0 cursor-pointer overflow-hidden rounded-md border p-0 shadow-[var(--shadow-md)] ${
                  image.id === primaryImage?.id
                    ? "border-primary"
                    : "border-(--border-strong)"
                }`}
                aria-label={t("recipe:detail.galleryImage", {
                  count: index + 1,
                })}
                aria-pressed={image.id === primaryImage?.id}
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
      </div>

      <RecipeGalleryDialog
        images={recipe.images}
        title={recipe.title}
        image={galleryImage}
        open={galleryOpen}
        onOpenChange={setGalleryOpen}
        onSelect={setGalleryImageId}
      />

      <div className="flex min-h-0 flex-1 flex-col gap-5 px-4 pt-6 pb-10 md:px-8 md:pb-6">
        <header className="flex flex-none flex-col gap-4 md:flex-row md:items-end md:justify-between md:gap-6">
          <div className="flex min-w-0 flex-col gap-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="font-display text-[34px] leading-[1.15] font-medium tracking-tight text-(--text-strong)">
                {recipe.title}
              </h1>
              {recipe.state === "draft" ? (
                <Badge variant="secondary">{t("recipe:detail.draft")}</Badge>
              ) : null}
              {recipe.archivedAt !== null ? (
                <Badge variant="outline">{t("recipe:detail.archived")}</Badge>
              ) : null}
            </div>
            {/* The meta run is mono (DS --type-numeric at 12px), not the body
                sans — the numbers are meant to line up column-wise between
                recipes. The interpuncts are --border-strong, a full tier
                dimmer than the values they separate. */}
            <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 font-mono text-xs leading-[18px] font-medium text-(--text-muted)">
              <span>
                {t("recipe:detail.servings", { count: recipe.servings ?? "—" })}
              </span>
              <span aria-hidden="true" className="text-(--border-strong)">
                {"·"}
              </span>
              <span>
                {t("recipe:detail.ingredientCount", {
                  count: recipe.ingredientLines.length,
                })}
              </span>
              {recipe.sources[0]?.url ? (
                <>
                  <span aria-hidden="true" className="text-(--border-strong)">
                    {"·"}
                  </span>
                  <a
                    href={recipe.sources[0].url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-(--text-link) hover:text-(--text-link-hover) hover:underline"
                  >
                    {sourceHost(recipe.sources[0].url)}
                    <ExternalLink className="size-3" />
                  </a>
                </>
              ) : null}
            </div>
            {recipe.tags.length > 0 ? (
              <div className="mt-0.5 flex flex-wrap gap-2">
                {recipe.tags.map((tag) => (
                  <Tag key={tag.id} color={tagColor(tag.name)}>
                    {tag.name}
                  </Tag>
                ))}
              </div>
            ) : null}
          </div>
          <div className="flex flex-none flex-col gap-2 text-xs leading-4 text-(--text-subtle) md:items-end">
            <span>
              {byline === null
                ? t("recipe:detail.added", { time: createdTime })
                : t("recipe:detail.addedBy", {
                    time: createdTime,
                    name: byline,
                  })}
            </span>
            <WakeLockToggle />
          </div>
        </header>

        {/* 340px is a fixed rail, not a fraction: the ingredient column is a
            reference the eye returns to, and it must not reflow as the
            method column grows. */}
        <div className="recipe-print-grid hidden min-h-0 flex-1 gap-8 md:grid md:grid-cols-[340px_minmax(0,1fr)]">
          <section className="flex min-h-0 flex-col gap-3 overflow-y-auto">
            <SectionHeading>{t("recipe:detail.ingredients")}</SectionHeading>
            {ingredients}
          </section>
          {/* Notes and Source ride at the bottom of the method column: 5a has
              no room for them below the fold that no longer exists, and
              dropping them would strand them on the phone tabs. */}
          <section className="flex min-h-0 flex-col gap-3 overflow-y-auto">
            <SectionHeading>{t("recipe:detail.steps")}</SectionHeading>
            {steps}
            <SectionHeading className="mt-3">
              {t("recipe:detail.notes")}
            </SectionHeading>
            {notes}
            <SectionHeading className="mt-3">
              {t("recipe:detail.source")}
            </SectionHeading>
            {source}
          </section>
        </div>

        <div className="md:hidden">
          <Tabs defaultValue="ingredients">
            <TabsList className="w-full">
              <TabsTrigger value="ingredients">
                {t("recipe:detail.ingredients")}
              </TabsTrigger>
              <TabsTrigger value="steps">
                {t("recipe:detail.steps")}
              </TabsTrigger>
              <TabsTrigger value="notes">
                {t("recipe:detail.notes")}
              </TabsTrigger>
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
  onOpenGallery,
}: {
  image: RecipeRecord["images"][number] | undefined;
  title: string;
  onOpenGallery: () => void;
}) {
  const { t } = useTranslation();
  /* Full-bleed band under the top bar — square corners, no side gutter, a
     single hairline where it meets the content. 180px on the phone (5c),
     220px on the desktop screen (5a). */
  const frame =
    "recipe-print-hero h-[180px] w-full flex-none border-b border-(--border-subtle) md:h-[220px]";
  if (image === undefined) {
    return (
      <div
        className={`${frame} flex items-center justify-center bg-[linear-gradient(155deg,var(--crumb-700),var(--crumb-850)_60%,var(--crumb-900))] text-(--crumb-500)`}
      >
        <Image className="size-[26px]" />
        <span className="sr-only">{t("recipe:detail.noImage")}</span>
      </div>
    );
  }
  return (
    <button
      type="button"
      className={`${frame} group block cursor-zoom-in appearance-none border-0 bg-transparent p-0 text-left`}
      aria-label={t("recipe:detail.openGallery")}
      onClick={onOpenGallery}
    >
      <img
        className="size-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
        src={image.url}
        alt={title}
      />
    </button>
  );
}

function RecipeGalleryDialog({
  images,
  title,
  image,
  open,
  onOpenChange,
  onSelect,
}: {
  images: RecipeRecord["images"];
  title: string;
  image: RecipeRecord["images"][number] | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (imageId: string) => void;
}) {
  const { t } = useTranslation();
  if (image === undefined) return null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* Fullscreen lightbox: the photo gets the whole viewport on black, so
          the default centred card (and its ghost X, which vanished against
          the photo) is overridden wholesale. */}
      <DialogContent
        className="inset-0 top-0 left-0 flex h-dvh max-h-none w-full max-w-none translate-x-0 translate-y-0 flex-col gap-0 overflow-hidden rounded-none bg-black p-0 shadow-none ring-0 sm:max-w-none"
        showCloseButton={false}
      >
        <DialogTitle className="sr-only">
          {t("recipe:detail.galleryTitle")}
        </DialogTitle>
        <DialogDescription className="sr-only">
          {t("recipe:detail.galleryDescription", { title })}
        </DialogDescription>
        <div className="flex min-h-0 flex-1 items-center justify-center p-2 sm:p-6">
          <img
            src={image.url}
            alt={title}
            className="max-h-full max-w-full object-contain"
          />
        </div>
        {images.length > 1 ? (
          <div className="shrink-0 overflow-x-auto px-3 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
            <div className="mx-auto flex w-max gap-2">
              {images.map((galleryImage, index) => (
                <Button
                  key={galleryImage.id}
                  type="button"
                  variant="ghost"
                  className={`h-14 w-20 shrink-0 cursor-pointer overflow-hidden rounded-lg border-2 p-0 sm:h-16 sm:w-24 ${
                    galleryImage.id === image.id
                      ? "border-primary"
                      : "border-transparent opacity-60 hover:opacity-100"
                  }`}
                  aria-label={t("recipe:detail.galleryImage", {
                    count: index + 1,
                  })}
                  aria-pressed={galleryImage.id === image.id}
                  onClick={() => onSelect(galleryImage.id)}
                >
                  <img
                    src={galleryImage.thumbUrl ?? galleryImage.url}
                    alt=""
                    className="size-full object-cover"
                  />
                </Button>
              ))}
            </div>
          </div>
        ) : null}
        <DialogClose
          render={
            <Button
              variant="ghost"
              size="icon"
              className="absolute top-[max(0.75rem,env(safe-area-inset-top))] right-[max(0.75rem,env(safe-area-inset-right))] size-11 rounded-full bg-black/60 text-white ring-1 ring-white/25 backdrop-blur-sm hover:bg-black/80 hover:text-white"
            />
          }
          aria-label={t("recipe:detail.closeGallery")}
        >
          <X className="size-5" />
        </DialogClose>
      </DialogContent>
    </Dialog>
  );
}

function IngredientList({
  recipe,
  unitNames,
}: {
  recipe: RecipeRecord;
  unitNames: Map<string, string>;
}) {
  const { t } = useTranslation();
  const runs = contiguousSectionRuns(recipe.ingredientLines);
  if (runs.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">{t("recipe:detail.none")}</p>
    );
  }

  const renderLine = (line: RecipeRecord["ingredientLines"][number]) => {
    // quantityRaw is non-null only when the parser could not trust its
    // quantity/unit, and then it holds the WHOLE original line. Render that
    // line as body text with an empty quantity gutter: forcing it into the
    // mono quantity column ran a full sentence through a flex-none run and
    // pushed the list into a horizontal scrollbar. Structured quantities
    // still win when present: the editor does not clear quantityRaw, so a
    // hand-entered amount must not be hidden behind the stale import line.
    const fallback =
      line.quantityMin === null && line.quantityMax === null
        ? line.quantityRaw
        : null;
    const food = fallback ?? line.foodName ?? line.rawText;
    const unit =
      line.unit === null ? null : (unitNames.get(line.unit) ?? line.unit);
    // The DS renders quantity and unit as ONE column ("200 g", "2 tbsp"),
    // not two — .bc-ing__qty is a single 66px-wide mono run. An absent
    // quantity renders as empty rather than an em dash so the column reads
    // as a blank gutter, the way the mockup's "black pepper" line does.
    const amount =
      fallback === null
        ? [quantity(line.quantityMin, line.quantityMax), unit]
            .filter((part) => part !== null)
            .join(" ")
        : "";
    return (
      <li
        key={line.id}
        className="flex items-baseline gap-3 rounded-sm px-2 py-1.5"
      >
        <span className="type-numeric min-w-[66px] flex-none text-(--crust-300)">
          {amount}
        </span>
        <span className="min-w-0 flex-1 text-sm leading-md break-words text-(--text-body)">
          {food}
          {line.prepNote && fallback === null ? (
            <span className="text-(--text-subtle)">{` — ${line.prepNote}`}</span>
          ) : null}
          {line.matchState !== "matched" ? (
            <Badge variant="outline" className="ml-2 align-middle">
              {t("recipe:detail.unmatched")}
            </Badge>
          ) : null}
        </span>
      </li>
    );
  };
  // .bc-ing is a bare 1px-gutter stack — no card, no border, no dividers.
  // Nothing here is interactive: the ingredient column is the reference you
  // glance back at, and the method column is what tracks progress.
  const renderList = (items: RecipeRecord["ingredientLines"]) => (
    <ul className="flex flex-col gap-px">{items.map(renderLine)}</ul>
  );

  if (runs.length === 1 && runs[0]!.section === null) {
    return renderList(runs[0]!.items);
  }
  return (
    <div>
      {runs.map((run) => (
        <div
          key={`ingredient-run-${run.start}`}
          className="recipe-print-section break-inside-avoid"
        >
          {normaliseSection(run.section) !== null ? (
            <h3 className="recipe-print-section-heading mt-3 mb-1.5 text-[10px] leading-none font-semibold tracking-caps text-(--text-subtle) uppercase first:mt-0">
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
  current,
  onSelect,
}: {
  recipe: RecipeRecord;
  current: number;
  onSelect: (index: number) => void;
}) {
  const { t } = useTranslation();
  const runs = contiguousSectionRuns(recipe.steps);
  if (runs.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">{t("recipe:detail.none")}</p>
    );
  }

  const renderStep = (step: RecipeRecord["steps"][number], index: number) => {
    const isActive = index === current;
    const isDone = index < current;
    return (
      <li key={step.id}>
        <button
          type="button"
          aria-current={isActive ? "step" : undefined}
          aria-label={t("recipe:detail.goToStep", { count: index + 1 })}
          className={`flex w-full gap-4 rounded-lg border p-3 text-left transition-[background-color,border-color,opacity] ${
            isDone
              ? "border-transparent opacity-50"
              : isActive
                ? "border-(--primary-soft-border) bg-(--primary-soft)"
                : "border-transparent hover:bg-(--surface-hover)"
          }`}
          onClick={() => onSelect(index)}
        >
          <span
            className={`flex size-[26px] flex-none items-center justify-center rounded-full border font-mono text-xs font-medium ${
              isActive
                ? "border-primary bg-primary text-primary-foreground"
                : "border-(--border-strong) bg-(--surface-raised) text-(--text-muted)"
            }`}
          >
            {index + 1}
          </span>
          <span className="min-w-0 flex-1 text-base leading-lg text-(--text-body)">
            {step.text}
          </span>
        </button>
      </li>
    );
  };
  const renderList = (items: RecipeRecord["steps"], start: number) => (
    <ol className="flex flex-col gap-4">
      {items.map((step, index) => renderStep(step, start + index))}
    </ol>
  );

  if (runs.length === 1 && runs[0]!.section === null) {
    return renderList(runs[0]!.items, 0);
  }
  return (
    <div className="flex flex-col gap-3">
      {runs.map((run) => (
        <div
          key={`step-run-${run.start}`}
          className="recipe-print-section flex flex-col gap-1.5 break-inside-avoid"
        >
          {normaliseSection(run.section) !== null ? (
            <h3 className="recipe-print-section-heading font-display text-[14px] leading-5 font-medium tracking-tight text-(--crust-200)">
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
  if (source.kind === "video" && source.blobId !== null) {
    return (
      <div className="flex flex-col gap-3">
        <p className="text-sm text-muted-foreground">
          {t("recipe:detail.fromVideo")}
        </p>
        <video
          controls
          preload="metadata"
          src={`/api/blobs/${source.blobId}`}
          aria-label={t("recipe:detail.sourceVideo")}
          className="max-h-96 w-full rounded-xl border bg-card"
        />
        {source.url !== null ? (
          <a
            href={source.url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex w-fit items-center gap-2 text-sm text-primary hover:underline"
          >
            <ExternalLink className="size-4" />
            {t("recipe:detail.openSource")}
          </a>
        ) : null}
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
    let requestInFlight: Promise<void> | null = null;
    const request = async () => {
      if (disposed || requestInFlight !== null) return;
      requestInFlight = (async () => {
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
        } finally {
          requestInFlight = null;
        }
      })();
      await requestInFlight;
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") void request();
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    void request();
    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      const lock = sentinel.current;
      sentinel.current = null;
      if (lock !== null) void lock.release();
    };
  }, [enabled, supported]);

  if (!supported) return null;
  return (
    <label className="flex cursor-pointer items-center gap-3 text-sm text-(--text-body)">
      <Switch checked={enabled} onCheckedChange={setEnabled} />
      {t("recipe:detail.keepAwake")}
    </label>
  );
}

function SectionHeading({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <h2 className={`type-eyebrow flex-none ${className ?? ""}`}>{children}</h2>
  );
}

function quantity(min: string | null, max: string | null): string | null {
  if (min !== null && max !== null && min !== max) return `${min}–${max}`;
  return min ?? max;
}

function sourceHost(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}
