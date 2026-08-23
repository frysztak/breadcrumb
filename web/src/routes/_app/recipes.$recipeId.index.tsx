import { createFileRoute } from "@tanstack/react-router";

import { RecipePage } from "@/features/recipe";
import { api } from "@/trpc/client";
import { queryClient } from "@/shared/lib/query-client";
import { Skeleton } from "@/shared/components/ui/skeleton";

/** The recipe detail surface: the index route of /recipes/$recipeId, so the
 * parent can be a pure layout that renders its children (/edit) through the
 * Outlet. Without an Outlet the edit route's component never mounts. */
export const Route = createFileRoute("/_app/recipes/$recipeId/")({
  loader: async ({ params }) => {
    try {
      const recipe = await queryClient.ensureQueryData(
        api.recipes.byId.queryOptions({ id: params.recipeId }),
      );
      return { pageCrumb: recipe.title };
    } catch {
      return { pageCrumb: null };
    }
  },
  pendingComponent: RecipePending,
  component: RecipeRoute,
});

function RecipePending() {
  return (
    <div className="mx-auto flex w-full max-w-(--content-max) flex-col gap-5 px-6 pt-8">
      <Skeleton className="h-64 w-full rounded-2xl" />
      <Skeleton className="h-16 w-2/3" />
      <Skeleton className="h-80 w-full rounded-xl" />
    </div>
  );
}

function RecipeRoute() {
  const { recipeId } = Route.useParams();
  return <RecipePage recipeId={recipeId} />;
}
