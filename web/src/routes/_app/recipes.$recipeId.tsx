import { createFileRoute, Outlet } from "@tanstack/react-router";

/**
 * Layout route for /recipes/$recipeId: renders the index route (detail page)
 * or the /edit child through the Outlet. The detail surface lives in
 * recipes.$recipeId.index.tsx; without this Outlet the child route's
 * component never mounts (edit button navigated but nothing rendered).
 */
export const Route = createFileRoute("/_app/recipes/$recipeId")({
  component: RecipeRoute,
});

function RecipeRoute() {
  return <Outlet />;
}
