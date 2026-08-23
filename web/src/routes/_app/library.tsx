import { createFileRoute } from "@tanstack/react-router";

import { LibraryPage } from "@/features/library";
import { api } from "@/trpc/client";
import { Skeleton } from "@/shared/components/ui/skeleton";

export const Route = createFileRoute("/_app/library")({
  loader: ({ context }) =>
    context.queryClient.ensureInfiniteQueryData(
      api.recipes.list.infiniteQueryOptions(
        { limit: 40 },
        { getNextPageParam: (lastPage) => lastPage.nextCursor },
      ),
    ),
  pendingComponent: LibraryPending,
  component: LibraryPage,
});

function LibraryPending() {
  return (
    <div className="mx-auto flex w-full max-w-(--content-max) flex-col gap-4 px-6 pt-8">
      <Skeleton className="h-10 w-48" />
      <div className="grid grid-cols-2 gap-5 lg:grid-cols-4">
        {Array.from({ length: 8 }, (_, index) => (
          <Skeleton key={index} className="aspect-4/3 rounded-xl" />
        ))}
      </div>
    </div>
  );
}
