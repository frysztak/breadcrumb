import { createFileRoute } from "@tanstack/react-router";

import { CapturePage } from "@/features/capture";
import { api } from "@/trpc/client";
import { Skeleton } from "@/shared/components/ui/skeleton";

export const Route = createFileRoute("/_app/capture")({
  loader: ({ context }) =>
    context.queryClient.ensureQueryData(
      api.settings.capabilities.queryOptions(),
    ),
  pendingComponent: CapturePending,
  component: CapturePage,
});

function CapturePending() {
  return (
    <div className="mx-auto flex w-full max-w-(--content-max) flex-col gap-4 px-6 pt-8">
      <Skeleton className="h-10 w-56" />
      <div className="grid gap-5 sm:grid-cols-3">
        <Skeleton className="h-64 rounded-xl" />
        <Skeleton className="h-64 rounded-xl" />
        <Skeleton className="h-64 rounded-xl" />
      </div>
    </div>
  );
}
