import { createFileRoute } from "@tanstack/react-router";

import { SettingsPage } from "@/features/settings";
import { api } from "@/trpc/client";
import { Skeleton } from "@/shared/components/ui/skeleton";

export const Route = createFileRoute("/_app/settings")({
  loader: ({ context }) =>
    context.queryClient.ensureQueryData(
      api.settings.capabilities.queryOptions(),
    ),
  pendingComponent: SettingsPending,
  component: SettingsPage,
});

function SettingsPending() {
  return (
    <div className="mx-auto flex w-full max-w-(--content-max) flex-col gap-4 px-6 pt-8">
      <Skeleton className="h-10 w-48" />
      <Skeleton className="h-40 w-full rounded-xl" />
      <Skeleton className="h-40 w-full rounded-xl" />
    </div>
  );
}
