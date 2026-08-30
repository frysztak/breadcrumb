import * as React from "react";
import { useFormStatus } from "react-dom";
import { FormProvider } from "react-hook-form";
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
import type { UnitOption } from "@/features/recipe/ingredient-row-editor";
import { api } from "@/trpc/client";
import { Alert, AlertDescription } from "@/shared/components/ui/alert";
import { Badge } from "@/shared/components/ui/badge";
import { Button } from "@/shared/components/ui/button";
import { toast } from "@/shared/components/ui/toast";
import { useRecipeFormController } from "./recipe-form-controller";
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

export function blankRecipeDraft(
  language: string,
  title = "",
): RecipeDocumentDraft {
  return {
    title,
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
  initialTitle,
  initialLanguage,
  units,
  onSave,
  onSaved,
  onImagesChanged,
  disableNavigationGuard = false,
}: {
  initialRecipe: RecipeRecord | null;
  /** Blank editor only: the name Capture's "Start blank" lane collected. */
  initialTitle?: string;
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
  const [initialDraft] = React.useState<RecipeDocumentDraft>(() =>
    initialRecipe === null
      ? blankRecipeDraft(initialLanguage, initialTitle)
      : draftFromRecipe(initialRecipe),
  );
  const validate = (
    draft: RecipeDocumentDraft,
  ): RecipeValidationError | null => {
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

  const { form, isDirty, staleNotice, saveState, saveAction } =
    useRecipeFormController({
      defaultValues: initialDraft,
      validate,
      save: async (draft) => {
        const result = await onSave(draft);
        return {
          draft: draftFromRecipe(result.recipe),
          result: result.recipe,
          stale: result.stale,
        };
      },
      onSaved: (saved) => onSaved(saved.result),
      successTitle: () => t("recipe:editor.save.success"),
      failureTitle: t("recipe:editor.save.failed"),
      defaultIntent: "save",
    });

  return (
    <FormProvider {...form}>
      <title>
        {initialRecipe === null
          ? t("recipe:editor.newTitle")
          : initialRecipe.title}
      </title>
      <form
        action={saveAction}
        className="mx-auto max-w-[860px] px-4 pt-6 pb-8 md:px-6 md:pt-8"
      >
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
          <RecipeSaveButton />
        </div>

        {staleNotice ? (
          <Alert className="mb-4">
            <AlertTriangle />
            <AlertDescription>{t("recipe:editor.stale")}</AlertDescription>
          </Alert>
        ) : null}

        <RecipeDocumentEditor
          units={units}
          namespace="recipe"
          idPrefix="recipe"
          validationError={saveState.validationError}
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
          <RecipeSaveButton bottom />
        </div>
      </form>

      {!disableNavigationGuard ? (
        <UnsavedNavigationGuard
          isDirty={isDirty}
          title={t("recipe:editor.unsavedDialog.title")}
          description={t("recipe:editor.unsavedDialog.description")}
          stayLabel={t("recipe:editor.unsavedDialog.stay")}
          leaveLabel={t("recipe:editor.unsavedDialog.leave")}
        />
      ) : null}
    </FormProvider>
  );
}

function RecipeSaveButton({ bottom = false }: { bottom?: boolean }) {
  const { t } = useTranslation();
  const { pending } = useFormStatus();
  return (
    <Button type="submit" name="intent" value="save" disabled={pending}>
      {pending ? (
        <LoaderCircle data-icon="inline-start" className="animate-spin" />
      ) : bottom ? (
        <Check data-icon="inline-start" />
      ) : (
        <Save data-icon="inline-start" />
      )}
      {t("recipe:editor.save.label")}
    </Button>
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
      {source.kind === "video" && source.blobId !== null ? (
        <div className="mt-3 flex flex-col gap-3">
          <video
            controls
            preload="metadata"
            src={`/api/blobs/${source.blobId}`}
            aria-label={t("recipe:editor.source.video")}
            className="max-h-80 w-full rounded-xl border bg-card"
          />
          {source.url !== null ? (
            <a
              href={source.url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-2 text-sm text-primary hover:underline"
            >
              <ExternalLink className="size-4" />
              {t("recipe:editor.source.open")}
            </a>
          ) : null}
        </div>
      ) : source.url !== null ? (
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
