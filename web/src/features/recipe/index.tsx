import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { AlertTriangle } from "lucide-react";

import { useAuth } from "@/features/auth/use-auth";
import { api } from "@/trpc/client";
import { queryClient } from "@/shared/lib/query-client";
import { Button } from "@/shared/components/ui/button";
import { QueryErrorState } from "@/shared/components/query-error-state";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/shared/components/ui/empty";
import { Skeleton } from "@/shared/components/ui/skeleton";
import { toast } from "@/shared/components/ui/toast";
import { RecipeDetail } from "./recipe-detail";
import { patchFromDraft } from "./recipe-document";
import { RecipeEditor, type RecipeRecord } from "./recipe-editor";

export {
  IngredientRowEditor,
  type EditableIngredient,
  type IngredientMatchState,
  type UnitOption,
} from "./ingredient-row-editor";
export {
  RecipeDocumentEditor,
  type RecipeDocumentDraft,
  type RecipeValidationError,
} from "./document-editor";
export {
  draftFromRecipe,
  patchFromDraft,
  type RecipeDocumentSource,
} from "./recipe-document";
export type { RecipeRecord } from "./recipe-editor";

/** Full read surface for a recipe already in the library. */
export function RecipePage({ recipeId }: { recipeId: string }) {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const { user } = useAuth();
  const recipeQuery = useQuery(api.recipes.byId.queryOptions({ id: recipeId }));
  const recipe = recipeQuery.data as RecipeRecord | undefined;
  const unitsQuery = useQuery({
    ...api.units.list.queryOptions({
      language: recipe?.language ?? i18n.language,
    }),
    enabled: recipe !== undefined,
  });
  const archive = useMutation(api.recipes.archive.mutationOptions());
  const unarchive = useMutation(api.recipes.unarchive.mutationOptions());
  const deleteRecipe = useMutation(api.recipes.delete.mutationOptions());

  if (recipeQuery.isLoading) return <RecipeSkeleton />;
  if (recipeQuery.isError || recipe === undefined) return <RecipeUnavailable />;
  if (unitsQuery.isPending) return <RecipeSkeleton />;
  if (unitsQuery.isError) {
    return <RecipeDataError onRetry={() => unitsQuery.refetch()} />;
  }

  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries(
        api.recipes.byId.queryFilter({ id: recipeId }),
      ),
      queryClient.invalidateQueries(api.recipes.pathFilter()),
    ]);
  };
  const toggleArchive = async () => {
    try {
      if (recipe.archivedAt === null)
        await archive.mutateAsync({ id: recipe.id });
      else await unarchive.mutateAsync({ id: recipe.id });
      await refresh();
    } catch {
      toast.add({ type: "error", title: t("recipe:detail.actionFailed") });
      throw new Error("recipe archive failed");
    }
  };
  const remove = async () => {
    try {
      await deleteRecipe.mutateAsync({ id: recipe.id });
      await queryClient.invalidateQueries(api.recipes.pathFilter());
      await router.navigate({ to: "/library" });
    } catch {
      toast.add({ type: "error", title: t("recipe:detail.actionFailed") });
      throw new Error("recipe delete failed");
    }
  };

  return (
    <RecipeDetail
      key={recipe.id}
      recipe={recipe}
      units={unitsQuery.data ?? []}
      canDelete={user?.role === "admin" || recipe.importedByUserId === user?.id}
      currentUserId={user?.id}
      onEdit={() =>
        void router.navigate({
          to: "/recipes/$recipeId/edit",
          params: { recipeId },
        })
      }
      onArchive={toggleArchive}
      onDelete={remove}
    />
  );
}

/** Existing-recipe document editor. Its successful mutation writes the new
 * document directly into the detail query so returning there has no refetch
 * flash. */
export function RecipeEditPage({ recipeId }: { recipeId: string }) {
  const { i18n } = useTranslation();
  const router = useRouter();
  const recipeQuery = useQuery(api.recipes.byId.queryOptions({ id: recipeId }));
  const recipe = recipeQuery.data as RecipeRecord | undefined;
  const unitsQuery = useQuery({
    ...api.units.list.queryOptions({
      language: recipe?.language ?? i18n.language,
    }),
    enabled: recipe !== undefined,
  });
  const update = useMutation(api.recipes.update.mutationOptions());

  if (recipeQuery.isLoading) return <RecipeSkeleton />;
  if (recipeQuery.isError || recipe === undefined) return <RecipeUnavailable />;
  if (unitsQuery.isPending) return <RecipeSkeleton />;
  if (unitsQuery.isError) {
    return <RecipeDataError onRetry={() => unitsQuery.refetch()} />;
  }

  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries(
        api.recipes.byId.queryFilter({ id: recipeId }),
      ),
      queryClient.invalidateQueries(api.recipes.pathFilter()),
      queryClient.invalidateQueries(api.tags.pathFilter()),
    ]);
  };

  return (
    <RecipeEditor
      key={recipe.id}
      initialRecipe={recipe}
      initialLanguage={i18n.language}
      units={unitsQuery.data ?? []}
      onSave={async (draft) => {
        const result = await update.mutateAsync({
          id: recipe.id,
          version: recipe.version,
          patch: patchFromDraft(draft, recipe.state),
        });
        queryClient.setQueryData(
          api.recipes.byId.queryKey({ id: recipe.id }),
          result.recipe,
        );
        await Promise.all([
          queryClient.invalidateQueries(api.recipes.pathFilter()),
          queryClient.invalidateQueries(api.tags.pathFilter()),
        ]);
        return { recipe: result.recipe as RecipeRecord, stale: result.stale };
      }}
      onSaved={() =>
        void router.navigate({
          to: "/recipes/$recipeId",
          params: { recipeId },
          ignoreBlocker: true,
        })
      }
      onImagesChanged={refresh}
    />
  );
}

/** Blank editor reached from Capture's "Start blank" lane. */
export function RecipeCreatePage({ initialTitle }: { initialTitle?: string }) {
  const { i18n } = useTranslation();
  const router = useRouter();
  const unitsQuery = useQuery(
    api.units.list.queryOptions({ language: i18n.language }),
  );
  const create = useMutation(api.recipes.create.mutationOptions());

  if (unitsQuery.isPending) return <RecipeSkeleton />;
  if (unitsQuery.isError) {
    return <RecipeDataError onRetry={() => unitsQuery.refetch()} />;
  }

  return (
    <RecipeEditor
      key="new"
      initialRecipe={null}
      initialTitle={initialTitle}
      initialLanguage={i18n.language}
      units={unitsQuery.data ?? []}
      onSave={async (draft) => {
        const recipe = await create.mutateAsync(patchFromDraft(draft, "draft"));
        queryClient.setQueryData(
          api.recipes.byId.queryKey({ id: recipe.id }),
          recipe,
        );
        await Promise.all([
          queryClient.invalidateQueries(api.recipes.pathFilter()),
          queryClient.invalidateQueries(api.tags.pathFilter()),
        ]);
        return { recipe: recipe as RecipeRecord, stale: false };
      }}
      onSaved={(recipe) =>
        void router.navigate({
          to: "/recipes/$recipeId",
          params: { recipeId: recipe.id },
          ignoreBlocker: true,
        })
      }
    />
  );
}

function RecipeDataError({ onRetry }: { onRetry: () => unknown }) {
  return (
    <div className="mx-auto max-w-(--content-max) px-6 pt-8">
      <QueryErrorState onRetry={onRetry} />
    </div>
  );
}

function RecipeUnavailable() {
  const { t } = useTranslation();
  return (
    <div className="mx-auto max-w-(--content-max) px-6 pt-8">
      <Empty className="min-h-72 border bg-card">
        <EmptyMedia variant="icon">
          <AlertTriangle />
        </EmptyMedia>
        <EmptyHeader>
          <EmptyTitle>{t("recipe:notFoundTitle")}</EmptyTitle>
          <EmptyDescription>{t("recipe:notFound")}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button render={<Link to="/library" />}>
            {t("recipe:backToLibrary")}
          </Button>
        </EmptyContent>
      </Empty>
    </div>
  );
}

function RecipeSkeleton() {
  return (
    <div className="mx-auto flex max-w-(--content-max) flex-col gap-5 px-6 pt-8">
      <Skeleton className="h-64 w-full rounded-2xl" />
      <Skeleton className="h-16 w-2/3" />
      <div className="grid gap-8 md:grid-cols-2">
        <Skeleton className="h-80 w-full" />
        <Skeleton className="h-80 w-full" />
      </div>
    </div>
  );
}
