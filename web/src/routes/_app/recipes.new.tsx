import { createFileRoute } from "@tanstack/react-router";

import { RecipeCreatePage } from "@/features/recipe";

export const Route = createFileRoute("/_app/recipes/new")({
  component: RecipeCreatePage,
});
