import { createFileRoute } from "@tanstack/react-router";

import { RecipeEditPage } from "@/features/recipe";

export const Route = createFileRoute("/_app/recipes/$recipeId/edit")({
  component: RecipeEditRoute,
});

function RecipeEditRoute() {
  const { recipeId } = Route.useParams();
  return <RecipeEditPage recipeId={recipeId} />;
}
