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
    <div className="mx-auto flex w-full max-w-[680px] flex-col gap-4 px-4 pt-6 sm:px-6 sm:pt-8">
      <Skeleton className="h-10 w-56" />
      <Skeleton className="h-5 w-full max-w-[520px]" />
      <Skeleton className="h-[430px] rounded-xl" />
    </div>
  );
}
