import { createFileRoute } from "@tanstack/react-router";

import { RecipePage } from "@/features/recipe";

/** The recipe detail surface: the index route of /recipes/$recipeId, so the
 * parent can be a pure layout that renders its children (/edit) through the
 * Outlet. Without an Outlet the edit route's component never mounts. */
export const Route = createFileRoute("/_app/recipes/$recipeId/")({
  component: RecipeRoute,
});

function RecipeRoute() {
  const { recipeId } = Route.useParams();
  return <RecipePage recipeId={recipeId} />;
}
