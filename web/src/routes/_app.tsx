import { createFileRoute, redirect } from "@tanstack/react-router";

import { AppShell } from "@/shared/components/app-shell";
import { api } from "@/trpc/client";
import { queryClient } from "@/shared/lib/query-client";
import { syncLanguageFromUser } from "@/i18n";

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
    // Detection order (raz.25): the user profile's ui_language wins over
    // localStorage and navigator. AWAITED so the first paint is already in
    // the user's language — i18next applies the change after an async
    // resource load, and a fire-and-forget call would let the shell render
    // in the detected language first (English flash on a Polish profile).
    await syncLanguageFromUser(me.uiLanguage);
    return { user: me };
  },
  component: AppShell,
});
