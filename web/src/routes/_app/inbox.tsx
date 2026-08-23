import { createFileRoute } from "@tanstack/react-router";

import { ImportInboxPage } from "@/features/import-inbox";
import { api } from "@/trpc/client";
import { Skeleton } from "@/shared/components/ui/skeleton";

export const Route = createFileRoute("/_app/inbox")({
  loader: ({ context }) =>
    context.queryClient.ensureInfiniteQueryData(
      api.jobs.list.infiniteQueryOptions(
        { limit: 25 },
        { getNextPageParam: (lastPage) => lastPage.nextCursor },
      ),
    ),
  pendingComponent: InboxPending,
  component: ImportInboxPage,
});

function InboxPending() {
  return (
    <div className="mx-auto flex w-full max-w-(--content-max) flex-col gap-4 px-6 pt-8">
      <Skeleton className="h-10 w-48" />
      <Skeleton className="h-80 w-full rounded-xl" />
    </div>
  );
}
