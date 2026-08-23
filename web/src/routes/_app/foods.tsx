import { createFileRoute } from "@tanstack/react-router";

import { FoodsPage } from "@/features/foods";
import { api } from "@/trpc/client";
import { Skeleton } from "@/shared/components/ui/skeleton";

export const Route = createFileRoute("/_app/foods")({
  loader: ({ context }) =>
    context.queryClient.ensureInfiniteQueryData(
      api.foods.list.infiniteQueryOptions(
        { limit: 25 },
        { getNextPageParam: (lastPage) => lastPage.nextCursor },
      ),
    ),
  pendingComponent: FoodsPending,
  component: FoodsPage,
});

function FoodsPending() {
  return (
    <div className="mx-auto flex w-full max-w-(--content-max) flex-col gap-4 px-6 pt-8">
      <Skeleton className="h-10 w-56" />
      <Skeleton className="h-96 w-full rounded-xl" />
    </div>
  );
}
