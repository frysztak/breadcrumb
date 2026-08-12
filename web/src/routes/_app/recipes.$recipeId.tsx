import { createFileRoute } from "@tanstack/react-router";

import { RecipePage } from "@/features/recipe";

export const Route = createFileRoute("/_app/recipes/$recipeId")({
  component: RecipeRoute,
});

function RecipeRoute() {
  const { recipeId } = Route.useParams();
  return <RecipePage recipeId={recipeId} />;
}
