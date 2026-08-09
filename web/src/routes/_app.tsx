import { createFileRoute, redirect } from "@tanstack/react-router";

import { AppShell } from "@/shared/components/app-shell";
import { api } from "@/trpc/client";
import { queryClient } from "@/shared/lib/query-client";

export const Route = createFileRoute("/_app")({
  beforeLoad: async () => {
    // Guard: only a signed-in user may render the shell. auth.me is cached
    // here so the Rail/useAuth render without a loading state.
    const me = await queryClient.ensureQueryData({
      ...api.auth.me.queryOptions(),
      // ensureQueryData returns cached data without refetching regardless of
      // staleTime — without this a server-side revocation leaves the guard
      // passing from cache forever.
      revalidateIfStale: true,
    });
    if (me === null) throw redirect({ to: "/login" });
    return { user: me };
  },
  component: AppShell,
});
