import { createFileRoute } from "@tanstack/react-router";

import { RecipeCreatePage } from "@/features/recipe";
import { api } from "@/trpc/client";
import i18n from "@/i18n";
import { Skeleton } from "@/shared/components/ui/skeleton";

export const Route = createFileRoute("/_app/recipes/new")({
  // Capture's "Start blank" lane carries the optional recipe name it asked
  // for straight into the editor's title field.
  validateSearch: (search: Record<string, unknown>): { title?: string } => ({
    title:
      typeof search.title === "string" && search.title !== ""
        ? search.title
        : undefined,
  }),
  loader: ({ context }) =>
    context.queryClient.ensureQueryData(
      api.units.list.queryOptions({ language: i18n.language }),
    ),
  pendingComponent: RecipeCreatePending,
  component: RecipeCreateRoute,
});

function RecipeCreateRoute() {
  const { title } = Route.useSearch();
  return <RecipeCreatePage initialTitle={title} />;
}

function RecipeCreatePending() {
  return (
    <div className="mx-auto flex w-full max-w-[860px] flex-col gap-5 px-6 pt-8">
      <Skeleton className="h-12 w-2/3" />
      <Skeleton className="h-96 w-full rounded-xl" />
    </div>
  );
}
