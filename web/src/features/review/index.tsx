import * as React from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import {
  AlertTriangle,
  Check,
  Image,
  LoaderCircle,
  Minus,
  Plus,
  Save,
  Trash2,
} from "lucide-react";

import {
  RecipeDocumentEditor,
  type RecipeDocumentDraft,
  type RecipeValidationError,
  UnsavedNavigationGuard,
} from "@/features/recipe/document-editor";
import type {
  EditableIngredient,
  UnitOption,
} from "@/features/recipe/ingredient-row-editor";
import {
  draftFromRecipe as documentDraftFromRecipe,
  patchFromDraft,
  type RecipeDocumentSource,
} from "@/features/recipe/recipe-document";
import { ImageManager } from "@/features/recipe/recipe-editor";
import { api } from "@/trpc/client";
import { queryClient } from "@/shared/lib/query-client";
import { PageCrumb } from "@/shared/components/page-crumbs";
import { useIsMobile } from "@/shared/hooks/use-mobile";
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
import { Alert, AlertDescription } from "@/shared/components/ui/alert";
import { Button } from "@/shared/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/shared/components/ui/empty";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/shared/components/ui/sheet";
import { Skeleton } from "@/shared/components/ui/skeleton";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/shared/components/ui/tabs";
import { toast } from "@/shared/components/ui/toast";

export { UnsavedChangesDialog } from "@/features/recipe/document-editor";

interface ReviewSource {
  kind: "web" | "image" | "video";
  blobId: string | null;
  readerText: string | null;
  structuredData: unknown;
  mappedData: unknown;
}

export interface ReviewRecipe extends RecipeDocumentSource {
  id: string;
  state: "draft" | "reviewed";
  version: number;
  mainImageId: string | null;
  images: Array<{
    id: string;
    blobId: string;
    position: number;
    url: string;
    thumbUrl: string | null;
  }>;
  sources: ReviewSource[];
}

export interface ReviewDraft extends RecipeDocumentDraft {
  recipeId: string;
  version: number;
}

type SaveAction = "draft" | "reviewed";

interface MissingData {
  quantityCount: number;
  unmatchedCount: number;
  missingSteps: boolean;
  firstQuantityKey: string | null;
  firstUnmatchedKey: string | null;
}

/** Pure summary counts let the UI and tests agree on the exact data rule:
 * a gap comes from the two stored quantity fields and match_state, not from a
 * a guessed display name. Section headings are row metadata, never summary
 * rows themselves. */
export function missingDataFor(draft: ReviewDraft): MissingData {
  const noQuantity = draft.ingredients.filter(
    (line) => line.quantityMin.trim() === "" && line.quantityMax.trim() === "",
  );
  const unmatched = draft.ingredients.filter(
    (line) => line.matchState !== "matched",
  );
  return {
    quantityCount: noQuantity.length,
    unmatchedCount: unmatched.length,
    missingSteps: draft.steps.length === 0,
    firstQuantityKey: noQuantity[0]?.key ?? null,
    firstUnmatchedKey: unmatched[0]?.key ?? null,
  };
}

function draftFromRecipe(recipe: ReviewRecipe): ReviewDraft {
  return {
    recipeId: recipe.id,
    version: recipe.version,
    ...documentDraftFromRecipe(recipe),
  };
}

function serialiseDraft(draft: ReviewDraft): string {
  return JSON.stringify(draft);
}

/** Data-loading shell for a single needs_review import. */
export function ReviewPage({ jobId }: { jobId: string }) {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const [reviewedRecipe, setReviewedRecipe] =
    React.useState<ReviewRecipe | null>(null);
  const [wasReviewable, setWasReviewable] = React.useState(false);
  const jobQuery = useQuery(api.jobs.byId.queryOptions({ id: jobId }));
  const job = jobQuery.data;
  const recipeId = job?.recipeId ?? reviewedRecipe?.id ?? null;
  const recipeQuery = useQuery({
    ...api.recipes.byId.queryOptions({
      id: recipeId ?? "00000000-0000-0000-0000-000000000000",
    }),
    enabled: recipeId !== null,
  });
  const recipe =
    reviewedRecipe ?? (recipeQuery.data as ReviewRecipe | undefined);
  const unitsQuery = useQuery({
    ...api.units.list.queryOptions({
      language: recipe?.language ?? i18n.language,
    }),
    enabled: recipe !== undefined,
  });
  const saveReview = useMutation(api.recipes.saveReview.mutationOptions());
  const discardReview = useMutation(
    api.recipes.discardReview.mutationOptions(),
  );

  React.useEffect(() => {
    if (job?.status === "needs_review") setWasReviewable(true);
  }, [job?.status]);

  React.useEffect(() => {
    if (reviewedRecipe !== null) {
      void queryClient.invalidateQueries(api.jobs.pathFilter());
    }
  }, [reviewedRecipe]);

  const reviewComplete =
    reviewedRecipe !== null || (wasReviewable && job?.status === "done");

  if (jobQuery.isLoading || (recipeId !== null && recipeQuery.isLoading)) {
    return <ReviewSkeleton />;
  }
  if (
    (jobQuery.isError && !reviewComplete) ||
    (recipeQuery.isError && !reviewComplete) ||
    (job === undefined && !reviewComplete) ||
    (job?.status !== "needs_review" && !reviewComplete) ||
    recipeId === null ||
    recipe === undefined
  ) {
    return <ReviewUnavailable />;
  }

  const save = async (draft: ReviewDraft, action: SaveAction) => {
    try {
      const result = await saveReview.mutateAsync({
        jobId,
        version: draft.version,
        action,
        patch: patchFromDraft(draft, action),
      });
      queryClient.setQueryData(
        api.recipes.byId.queryKey({ id: result.recipe.id }),
        result.recipe,
      );
      await Promise.all([
        ...(action === "draft"
          ? [queryClient.invalidateQueries(api.jobs.pathFilter())]
          : []),
        queryClient.invalidateQueries(api.recipes.pathFilter()),
        queryClient.invalidateQueries(api.tags.pathFilter()),
      ]);
      return { recipe: result.recipe as ReviewRecipe, stale: result.stale };
    } catch (error) {
      await Promise.all([
        queryClient.invalidateQueries(api.jobs.pathFilter()),
        queryClient.invalidateQueries(api.recipes.pathFilter()),
      ]);
      toast.add({ type: "error", title: t("review:save.failed") });
      throw error;
    }
  };

  const discard = async () => {
    try {
      await discardReview.mutateAsync({ jobId });
      await Promise.all([
        queryClient.invalidateQueries(api.jobs.pathFilter()),
        queryClient.invalidateQueries(api.recipes.pathFilter()),
      ]);
      await router.navigate({ to: "/inbox", ignoreBlocker: true });
    } catch (error) {
      await Promise.all([
        queryClient.invalidateQueries(api.jobs.pathFilter()),
        queryClient.invalidateQueries(api.recipes.pathFilter()),
      ]);
      toast.add({ type: "error", title: t("review:discard.failed") });
      throw error;
    }
  };

  const refreshImages = async () => {
    await Promise.all([
      queryClient.invalidateQueries(
        api.recipes.byId.queryFilter({ id: recipe.id }),
      ),
      queryClient.invalidateQueries(api.recipes.pathFilter()),
    ]);
  };

  return (
    <>
      {/* crumbsReview (3c) closes on the recipe under review. */}
      <PageCrumb label={recipe.title} />
      <ReviewEditor
        initialRecipe={recipe}
        units={unitsQuery.data ?? []}
        reviewComplete={reviewComplete}
        onSave={save}
        onDiscard={discard}
        onImagesChanged={refreshImages}
        onReviewed={(result) => {
          if (result.stale) {
            // Keep the completed document mounted before refreshing the job.
            // A stale reviewed save must visibly report its last-write-wins
            // result.
            setReviewedRecipe(result.recipe);
          } else {
            void queryClient.invalidateQueries(api.jobs.pathFilter());
            void router.navigate({ to: "/inbox", ignoreBlocker: true });
          }
        }}
      />
    </>
  );
}

export function ReviewEditor({
  initialRecipe,
  units,
  onSave,
  onDiscard,
  onImagesChanged,
  onReviewed,
  reviewComplete = false,
  disableNavigationGuard = false,
}: {
  initialRecipe: ReviewRecipe;
  units: UnitOption[];
  onSave: (
    draft: ReviewDraft,
    action: SaveAction,
  ) => Promise<{ recipe: ReviewRecipe; stale: boolean }>;
  onDiscard: () => Promise<void>;
  onImagesChanged?: () => Promise<void> | void;
  onReviewed?: (result: { recipe: ReviewRecipe; stale: boolean }) => void;
  reviewComplete?: boolean;
  disableNavigationGuard?: boolean;
}) {
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  const [draft, setDraft] = React.useState(() =>
    draftFromRecipe(initialRecipe),
  );
  const [baseline, setBaseline] = React.useState(() => serialiseDraft(draft));
  const [sourceOpen, setSourceOpen] = React.useState(false);
  const [saveError, setSaveError] =
    React.useState<RecipeValidationError | null>(null);
  const [isSaving, setIsSaving] = React.useState(false);
  const [isDiscarding, setIsDiscarding] = React.useState(false);
  const [discardOpen, setDiscardOpen] = React.useState(false);
  const [staleNotice, setStaleNotice] = React.useState(false);
  const isDirty = serialiseDraft(draft) !== baseline;

  // A new route may reuse this component instance. Do not reset if a query
  // refetches the same recipe while the person is editing it.
  React.useEffect(() => {
    if (draft.recipeId !== initialRecipe.id) {
      const next = draftFromRecipe(initialRecipe);
      setDraft(next);
      setBaseline(serialiseDraft(next));
      setStaleNotice(false);
    }
  }, [draft.recipeId, initialRecipe]);

  const summary = missingDataFor(draft);
  const updateDraft = (patch: Partial<ReviewDraft>) =>
    setDraft((current) => ({ ...current, ...patch }));
  const updateIngredient = (key: string, patch: Partial<EditableIngredient>) =>
    setDraft((current) => ({
      ...current,
      ingredients: current.ingredients.map((line) =>
        line.key === key ? { ...line, ...patch } : line,
      ),
    }));

  const validate = (): RecipeValidationError | null => {
    if (draft.title.trim() === "") return "title";
    if (draft.ingredients.some((line) => line.rawText.trim() === "")) {
      return "ingredientText";
    }
    if (draft.steps.some((step) => step.text.trim() === "")) {
      return "stepText";
    }
    return null;
  };

  const save = async (action: SaveAction) => {
    const error = validate();
    setSaveError(error);
    if (error !== null || isSaving) return;
    setIsSaving(true);
    try {
      const result = await onSave(draft, action);
      const next = draftFromRecipe(result.recipe);
      setDraft(next);
      setBaseline(serialiseDraft(next));
      setStaleNotice(result.stale);
      toast.add({
        type: "success",
        title: t(
          action === "reviewed"
            ? "review:save.reviewedSaved"
            : "review:save.draftSaved",
        ),
      });
      if (action === "reviewed") onReviewed?.(result);
    } catch {
      // The container already presents the translated failure toast.
    } finally {
      setIsSaving(false);
    }
  };

  const discard = async () => {
    if (isDiscarding) return;
    setIsDiscarding(true);
    try {
      await onDiscard();
    } catch {
      // The container already presents the translated failure toast.
    } finally {
      setIsDiscarding(false);
    }
  };

  const addIngredient = (section: string | null = null) => {
    const key = `new-${crypto.randomUUID()}`;
    updateDraft({
      ingredients: [
        ...draft.ingredients,
        {
          key,
          section,
          quantityMin: "",
          quantityMax: "",
          quantityRaw: null,
          unit: null,
          foodId: null,
          foodName: "",
          prepNote: "",
          rawText: "",
          matchState: "unmatched",
          foodText: null,
          suggestions: [],
          nameSuggestions: [],
        },
      ],
    });
  };
  const jumpTo = (id: string) =>
    document
      .getElementById(id)
      ?.scrollIntoView({ behavior: "smooth", block: "center" });

  const form = (
    <RecipeDocumentEditor
      draft={draft}
      units={units}
      namespace="review"
      idPrefix="review"
      validationError={saveError}
      beforeFields={<MissingDataSummary summary={summary} onJump={jumpTo} />}
      onDraftChange={updateDraft}
      onIngredientChange={updateIngredient}
      onIngredientRemove={(key) =>
        updateDraft({
          ingredients: draft.ingredients.filter((line) => line.key !== key),
        })
      }
      onAddIngredient={addIngredient}
    />
  );

  const actions = reviewComplete ? (
    <Button
      render={
        <Link to="/recipes/$recipeId" params={{ recipeId: draft.recipeId }} />
      }
    >
      <Check data-icon="inline-start" />
      {t("review:save.viewRecipe")}
    </Button>
  ) : (
    <SaveActions
      isSaving={isSaving}
      onSaveDraft={() => void save("draft")}
      onSaveReviewed={() => void save("reviewed")}
      onDiscard={() => setDiscardOpen(true)}
    />
  );

  const photoManager = (
    <ImageManager recipe={initialRecipe} onChanged={onImagesChanged} />
  );

  return (
    <div className="mx-auto max-w-190 px-4 pt-6 pb-8 md:px-6">
      {staleNotice ? (
        <Alert className="mb-4">
          <AlertTriangle />
          <AlertDescription>{t("review:stale")}</AlertDescription>
        </Alert>
      ) : null}

      {isMobile ? (
        <Tabs defaultValue="extraction">
          <TabsList className="w-full">
            <TabsTrigger value="extraction">
              {t("review:tabs.extraction")}
            </TabsTrigger>
            <TabsTrigger value="source">{t("review:tabs.source")}</TabsTrigger>
          </TabsList>
          <TabsContent value="extraction" className="mt-4">
            {form}
            {photoManager}
            <div className="sticky bottom-0 mt-4 border-t bg-background pt-3 pb-2">
              {actions}
            </div>
          </TabsContent>
          <TabsContent value="source" className="mt-4">
            <SourceDocument source={initialRecipe.sources[0]} />
          </TabsContent>
        </Tabs>
      ) : (
        <>
          {/* Sticky so Discard/Save stay reachable while the document below
              scrolls — the design's centrepiece review screen keeps these
              in a fixed top bar rather than only at the bottom. */}
          <div className="sticky top-0 z-10 -mx-4 mb-4 flex items-center justify-end gap-2 border-b bg-background/90 px-4 py-3 backdrop-blur-sm md:-mx-6 md:px-6">
            {actions}
          </div>
          <section className="mb-4 flex items-center gap-3 rounded-xl border bg-card p-3">
            <div className="flex size-11 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
              <Image />
            </div>
            <div className="min-w-0 flex-1">
              <h2 className="text-sm font-medium text-foreground">
                {t("review:source.title")}
              </h2>
            </div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setSourceOpen(true)}
            >
              {t("review:source.peek")}
            </Button>
          </section>
          {photoManager}
          {form}
        </>
      )}

      <Sheet open={sourceOpen} onOpenChange={setSourceOpen}>
        <SheetContent
          side="right"
          className="w-full overflow-y-auto sm:max-w-xl"
        >
          <SheetHeader>
            <SheetTitle>{t("review:source.title")}</SheetTitle>
            <SheetDescription>{t("review:source.hint")}</SheetDescription>
          </SheetHeader>
          <div className="px-4 pb-4">
            <SourceDocument source={initialRecipe.sources[0]} />
          </div>
        </SheetContent>
      </Sheet>

      <AlertDialog
        open={discardOpen}
        onOpenChange={(open) => {
          if (!open && !isDiscarding) setDiscardOpen(false);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("review:discardDialog.title")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("review:discardDialog.description")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isDiscarding}>
              {t("review:actions.cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={isDiscarding}
              onClick={() => void discard()}
            >
              {isDiscarding ? (
                <LoaderCircle
                  data-icon="inline-start"
                  className="animate-spin"
                />
              ) : (
                <Trash2 data-icon="inline-start" />
              )}
              {t("review:discardDialog.confirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {!disableNavigationGuard ? (
        <UnsavedNavigationGuard
          isDirty={isDirty}
          title={t("review:unsavedDialog.title")}
          description={t("review:unsavedDialog.description")}
          stayLabel={t("review:unsavedDialog.stay")}
          leaveLabel={t("review:unsavedDialog.leave")}
        />
      ) : null}
    </div>
  );
}

function MissingDataSummary({
  summary,
  onJump,
}: {
  summary: MissingData;
  onJump: (id: string) => void;
}) {
  const { t } = useTranslation();
  const items = [
    summary.quantityCount > 0 && summary.firstQuantityKey !== null
      ? {
          key: "quantity",
          id: `review-ingredient-${summary.firstQuantityKey}`,
          text: t("review:summary.noQuantity", {
            count: summary.quantityCount,
          }),
        }
      : null,
    summary.unmatchedCount > 0 && summary.firstUnmatchedKey !== null
      ? {
          key: "unmatched",
          id: `review-ingredient-${summary.firstUnmatchedKey}`,
          text: t("review:summary.unmatched", {
            count: summary.unmatchedCount,
          }),
        }
      : null,
    summary.missingSteps
      ? {
          key: "steps",
          id: "review-steps",
          text: t("review:summary.noSteps"),
        }
      : null,
  ].filter(
    (item): item is { key: string; id: string; text: string } => item !== null,
  );

  if (items.length === 0) return null;
  return (
    <Alert>
      <AlertTriangle />
      <div>
        <p className="font-medium">{t("review:summary.title")}</p>
        <ul className="mt-1 flex flex-col items-start gap-1">
          {items.map((item) => (
            <li key={item.key}>
              <Button
                type="button"
                variant="link"
                size="sm"
                className="h-auto px-0 text-left"
                onClick={() => onJump(item.id)}
              >
                {item.text}
              </Button>
            </li>
          ))}
        </ul>
      </div>
    </Alert>
  );
}

function SaveActions({
  isSaving,
  onSaveDraft,
  onSaveReviewed,
  onDiscard,
}: {
  isSaving: boolean;
  onSaveDraft: () => void;
  onSaveReviewed: () => void;
  onDiscard: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <Button
        type="button"
        variant="ghost"
        disabled={isSaving}
        onClick={onDiscard}
      >
        <Trash2 data-icon="inline-start" />
        {t("review:actions.discard")}
      </Button>
      <Button
        type="button"
        variant="secondary"
        disabled={isSaving}
        onClick={onSaveDraft}
      >
        {isSaving ? (
          <LoaderCircle data-icon="inline-start" className="animate-spin" />
        ) : (
          <Save data-icon="inline-start" />
        )}
        {t("review:actions.saveDraft")}
      </Button>
      <Button type="button" disabled={isSaving} onClick={onSaveReviewed}>
        {isSaving ? (
          <LoaderCircle data-icon="inline-start" className="animate-spin" />
        ) : (
          <Check data-icon="inline-start" />
        )}
        {t("review:actions.saveReviewed")}
      </Button>
    </div>
  );
}

function SourceDocument({ source }: { source: ReviewSource | undefined }) {
  const { t } = useTranslation();
  const [zoom, setZoom] = React.useState(1);
  if (source?.blobId !== null && source?.blobId !== undefined) {
    return (
      <div className="flex flex-col gap-3">
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            aria-label={t("review:source.zoomOut")}
            title={t("review:source.zoomOut")}
            onClick={() => setZoom((value) => Math.max(1, value - 0.25))}
          >
            <Minus />
          </Button>
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            aria-label={t("review:source.zoomIn")}
            title={t("review:source.zoomIn")}
            onClick={() => setZoom((value) => Math.min(3, value + 0.25))}
          >
            <Plus />
          </Button>
        </div>
        <div className="overflow-auto rounded-xl border bg-muted p-3">
          <img
            src={`/api/blobs/${source.blobId}`}
            alt={t("review:source.photo")}
            style={{ transform: `scale(${zoom})`, transformOrigin: "top left" }}
            className="max-w-none transition-transform"
          />
        </div>
      </div>
    );
  }

  const text =
    source?.readerText ??
    (source?.structuredData === null || source?.structuredData === undefined
      ? source?.mappedData === null || source?.mappedData === undefined
        ? null
        : JSON.stringify(source.mappedData, null, 2)
      : JSON.stringify(source.structuredData, null, 2));
  if (text === null || text === "") {
    return (
      <p className="text-sm text-muted-foreground">
        {t("review:source.unavailable")}
      </p>
    );
  }
  return (
    <pre className="max-h-[70dvh] overflow-auto whitespace-pre-wrap rounded-xl border bg-card p-4 font-sans text-sm leading-6 text-foreground">
      {text}
    </pre>
  );
}

function ReviewUnavailable() {
  const { t } = useTranslation();
  return (
    <div className="mx-auto max-w-(--content-max) px-6 pt-8">
      <Empty className="min-h-72 border bg-card">
        <EmptyMedia variant="icon">
          <AlertTriangle />
        </EmptyMedia>
        <EmptyHeader>
          <EmptyTitle>{t("review:notReadyTitle")}</EmptyTitle>
          <EmptyDescription>{t("review:notReady")}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button render={<Link to="/inbox" />}>
            {t("review:backToInbox")}
          </Button>
        </EmptyContent>
      </Empty>
    </div>
  );
}

function ReviewSkeleton() {
  return (
    <div className="mx-auto flex max-w-[760px] flex-col gap-5 px-4 pt-8 md:px-6">
      <Skeleton className="h-16 w-full" />
      <Skeleton className="h-20 w-full" />
      <Skeleton className="h-10 w-full" />
      <Skeleton className="h-44 w-full" />
      <Skeleton className="h-44 w-full" />
    </div>
  );
}
