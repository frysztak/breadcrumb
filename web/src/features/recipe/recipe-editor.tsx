import * as React from "react";
import { useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import {
  AlertTriangle,
  Check,
  ExternalLink,
  ImagePlus,
  LoaderCircle,
  Save,
  Star,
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
import { api } from "@/trpc/client";
import { Alert, AlertDescription } from "@/shared/components/ui/alert";
import { Badge } from "@/shared/components/ui/badge";
import { Button } from "@/shared/components/ui/button";
import { toast } from "@/shared/components/ui/toast";
import { draftFromRecipe, type RecipeDocumentSource } from "./recipe-document";
import { uploadRecipeImages } from "./upload";

export { draftFromRecipe, patchFromDraft } from "./recipe-document";

export interface RecipeSource {
  id: string;
  kind: "web" | "image" | "video";
  url: string | null;
  blobId: string | null;
  readerText: string | null;
  capturedAt: string | Date;
}

export interface RecipeRecord extends RecipeDocumentSource {
  id: string;
  state: "draft" | "reviewed";
  authorUserId: string | null;
  authorDisplayName: string | null;
  importedByUserId: string | null;
  importedByDisplayName: string | null;
  mainImageId: string | null;
  archivedAt: string | Date | null;
  version: number;
  createdAt: string | Date;
  updatedAt: string | Date;
  images: Array<{
    id: string;
    blobId: string;
    position: number;
    url: string;
    thumbUrl: string | null;
  }>;
  sources: RecipeSource[];
}

export function blankRecipeDraft(language: string): RecipeDocumentDraft {
  return {
    title: "",
    servings: "",
    language: language.slice(0, 2).toLowerCase() || "en",
    notes: "",
    tags: [],
    steps: [],
    ingredients: [],
  };
}

export function RecipeEditor({
  initialRecipe,
  initialLanguage,
  units,
  onSave,
  onSaved,
  onImagesChanged,
  disableNavigationGuard = false,
}: {
  initialRecipe: RecipeRecord | null;
  initialLanguage: string;
  units: UnitOption[];
  onSave: (
    draft: RecipeDocumentDraft,
  ) => Promise<{ recipe: RecipeRecord; stale: boolean }>;
  onSaved: (recipe: RecipeRecord) => void;
  onImagesChanged?: () => Promise<void> | void;
  disableNavigationGuard?: boolean;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = React.useState(() =>
    initialRecipe === null
      ? blankRecipeDraft(initialLanguage)
      : draftFromRecipe(initialRecipe),
  );
  const [baseline, setBaseline] = React.useState(() => JSON.stringify(draft));
  const [saveError, setSaveError] =
    React.useState<RecipeValidationError | null>(null);
  const [isSaving, setIsSaving] = React.useState(false);
  const [staleNotice, setStaleNotice] = React.useState(false);
  const isDirty = JSON.stringify(draft) !== baseline;

  React.useEffect(() => {
    const next =
      initialRecipe === null
        ? blankRecipeDraft(initialLanguage)
        : draftFromRecipe(initialRecipe);
    setDraft(next);
    setBaseline(JSON.stringify(next));
    setStaleNotice(false);
  }, [initialRecipe?.id]);

  const updateDraft = (patch: Partial<RecipeDocumentDraft>) =>
    setDraft((current) => ({ ...current, ...patch }));
  const updateIngredient = (key: string, patch: Partial<EditableIngredient>) =>
    setDraft((current) => ({
      ...current,
      ingredients: current.ingredients.map((line) =>
        line.key === key ? { ...line, ...patch } : line,
      ),
    }));
  const addIngredient = (section: string | null = null) =>
    updateDraft({
      ingredients: [
        ...draft.ingredients,
        {
          key: `new-${crypto.randomUUID()}`,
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

  const validate = (): RecipeValidationError | null => {
    if (draft.title.trim() === "") return "title";
    if (draft.servings.trim() === "") return "servings";
    if (draft.ingredients.some((line) => line.rawText.trim() === "")) {
      return "ingredientText";
    }
    if (draft.steps.some((step) => step.text.trim() === "")) {
      return "stepText";
    }
    return null;
  };

  const save = async () => {
    const error = validate();
    setSaveError(error);
    if (error !== null || isSaving) return;
    setIsSaving(true);
    try {
      const result = await onSave(draft);
      const next = draftFromRecipe(result.recipe);
      setDraft(next);
      setBaseline(JSON.stringify(next));
      setStaleNotice(result.stale);
      toast.add({ type: "success", title: t("recipe:editor.save.success") });
      onSaved(result.recipe);
    } catch {
      toast.add({ type: "error", title: t("recipe:editor.save.failed") });
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="mx-auto max-w-[860px] px-4 pt-6 pb-8 md:px-6 md:pt-8">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-3xl font-medium tracking-tight text-foreground">
            {t(
              initialRecipe === null
                ? "recipe:editor.newTitle"
                : "recipe:editor.title",
            )}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("recipe:editor.hint")}
          </p>
        </div>
        <Button type="button" disabled={isSaving} onClick={() => void save()}>
          {isSaving ? (
            <LoaderCircle data-icon="inline-start" className="animate-spin" />
          ) : (
            <Save data-icon="inline-start" />
          )}
          {t("recipe:editor.save.label")}
        </Button>
      </div>

      {staleNotice ? (
        <Alert className="mb-4">
          <AlertTriangle />
          <AlertDescription>{t("recipe:editor.stale")}</AlertDescription>
        </Alert>
      ) : null}

      <RecipeDocumentEditor
        draft={draft}
        units={units}
        namespace="recipe"
        idPrefix="recipe"
        validationError={saveError}
        onDraftChange={updateDraft}
        onIngredientChange={updateIngredient}
        onIngredientRemove={(key) =>
          updateDraft({
            ingredients: draft.ingredients.filter((line) => line.key !== key),
          })
        }
        onAddIngredient={addIngredient}
      />

      {initialRecipe !== null ? (
        <>
          <ImageManager recipe={initialRecipe} onChanged={onImagesChanged} />
          <EditorSource source={initialRecipe.sources[0]} />
        </>
      ) : (
        <p className="mt-5 text-sm text-muted-foreground">
          {t("recipe:editor.images.afterSave")}
        </p>
      )}

      <div className="mt-6 flex justify-end">
        <Button type="button" disabled={isSaving} onClick={() => void save()}>
          {isSaving ? (
            <LoaderCircle data-icon="inline-start" className="animate-spin" />
          ) : (
            <Check data-icon="inline-start" />
          )}
          {t("recipe:editor.save.label")}
        </Button>
      </div>

      {!disableNavigationGuard ? (
        <UnsavedNavigationGuard
          isDirty={isDirty}
          title={t("recipe:editor.unsavedDialog.title")}
          description={t("recipe:editor.unsavedDialog.description")}
          stayLabel={t("recipe:editor.unsavedDialog.stay")}
          leaveLabel={t("recipe:editor.unsavedDialog.leave")}
        />
      ) : null}
    </div>
  );
}

function EditorSource({ source }: { source: RecipeSource | undefined }) {
  const { t } = useTranslation();
  if (source === undefined) return null;
  return (
    <section className="mt-6 border-t pt-5">
      <h2 className="text-sm font-semibold text-foreground">
        {t("recipe:editor.source.title")}
      </h2>
      {source.url !== null ? (
        <a
          href={source.url}
          target="_blank"
          rel="noreferrer"
          className="mt-3 inline-flex items-center gap-2 text-sm text-primary hover:underline"
        >
          <ExternalLink className="size-4" />
          {t("recipe:editor.source.open")}
        </a>
      ) : source.blobId !== null ? (
        <img
          src={`/api/blobs/${source.blobId}`}
          alt={t("recipe:editor.source.photo")}
          className="mt-3 max-h-80 max-w-full rounded-xl border object-contain"
        />
      ) : (
        <p className="mt-2 text-sm text-muted-foreground">
          {t("recipe:editor.source.none")}
        </p>
      )}
    </section>
  );
}

/** Structural shape ImageManager needs — satisfied by both RecipeRecord
 * (the standalone editor) and ReviewRecipe (loadRecipe returns the same
 * images + mainImageId on both surfaces; review just didn't expose them). */
export interface ImageManagerRecipe {
  id: string;
  mainImageId: string | null;
  images: Array<{
    id: string;
    blobId: string;
    position: number;
    url: string;
    thumbUrl: string | null;
  }>;
}

export function ImageManager({
  recipe,
  onChanged,
}: {
  recipe: ImageManagerRecipe;
  onChanged?: () => Promise<void> | void;
}) {
  const { t } = useTranslation();
  const inputRef = React.useRef<HTMLInputElement>(null);
  const [isUploading, setIsUploading] = React.useState(false);
  const addImages = useMutation(api.recipes.addImages.mutationOptions());
  const setMainImage = useMutation(api.recipes.setMainImage.mutationOptions());
  const removeImage = useMutation(api.recipes.removeImage.mutationOptions());
  const isMutating =
    isUploading ||
    addImages.isPending ||
    setMainImage.isPending ||
    removeImage.isPending;

  const refresh = async () => {
    await onChanged?.();
  };

  const setMain = async (recipeImageId: string) => {
    try {
      await setMainImage.mutateAsync({ id: recipe.id, recipeImageId });
      await refresh();
    } catch {
      toast.add({ type: "error", title: t("recipe:editor.images.failed") });
    }
  };

  const remove = async (recipeImageId: string) => {
    try {
      await removeImage.mutateAsync({ recipeImageId });
      await refresh();
    } catch {
      toast.add({ type: "error", title: t("recipe:editor.images.failed") });
    }
  };

  const upload = async (files: File[]) => {
    if (files.length === 0 || isMutating) return;
    setIsUploading(true);
    try {
      const blobIds = await uploadRecipeImages(files);
      await addImages.mutateAsync({ id: recipe.id, blobIds });
      await refresh();
    } catch {
      toast.add({ type: "error", title: t("recipe:editor.images.failed") });
    } finally {
      setIsUploading(false);
    }
  };

  return (
    <section className="mt-6 border-t pt-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-foreground">
            {t("recipe:editor.images.title")}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("recipe:editor.images.hint")}
          </p>
        </div>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={isMutating}
          onClick={() => inputRef.current?.click()}
        >
          {isUploading ? (
            <LoaderCircle data-icon="inline-start" className="animate-spin" />
          ) : (
            <ImagePlus data-icon="inline-start" />
          )}
          {t("recipe:editor.images.add")}
        </Button>
        <input
          ref={inputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          multiple
          className="sr-only"
          onChange={(event) => {
            void upload(Array.from(event.target.files ?? []));
            event.target.value = "";
          }}
        />
      </div>

      {recipe.images.length === 0 ? (
        <p className="mt-4 text-sm text-muted-foreground">
          {t("recipe:editor.images.empty")}
        </p>
      ) : (
        <div className="my-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
          {recipe.images.map((image) => {
            const isMain = image.id === recipe.mainImageId;
            return (
              <article
                key={image.id}
                className="overflow-hidden rounded-xl border bg-card"
              >
                <img
                  src={image.thumbUrl ?? image.url}
                  alt={t("recipe:editor.images.image")}
                  className="aspect-4/3 w-full object-cover"
                />
                <div className="flex items-center justify-between gap-1 p-2">
                  {isMain ? (
                    <Badge variant="secondary">
                      <Star data-icon="inline-start" />
                      {t("recipe:editor.images.main")}
                    </Badge>
                  ) : (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={isMutating}
                      onClick={() => void setMain(image.id)}
                    >
                      <Star data-icon="inline-start" />
                      {t("recipe:editor.images.setMain")}
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    disabled={isMutating}
                    aria-label={t("recipe:editor.images.remove")}
                    title={t("recipe:editor.images.remove")}
                    onClick={() => void remove(image.id)}
                  >
                    <Trash2 />
                  </Button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
