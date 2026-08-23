import { createFileRoute } from "@tanstack/react-router";

import { RecipeEditPage } from "@/features/recipe";
import { api } from "@/trpc/client";
import { queryClient } from "@/shared/lib/query-client";
import { Skeleton } from "@/shared/components/ui/skeleton";

export const Route = createFileRoute("/_app/recipes/$recipeId/edit")({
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
  pendingComponent: RecipeEditPending,
  component: RecipeEditRoute,
});

function RecipeEditPending() {
  return (
    <div className="mx-auto flex w-full max-w-[860px] flex-col gap-5 px-6 pt-8">
      <Skeleton className="h-12 w-2/3" />
      <Skeleton className="h-96 w-full rounded-xl" />
    </div>
  );
}

function RecipeEditRoute() {
  const { recipeId } = Route.useParams();
  return <RecipeEditPage recipeId={recipeId} />;
}
