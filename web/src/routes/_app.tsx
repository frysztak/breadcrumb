import { createFileRoute, redirect } from "@tanstack/react-router";

import { AppShell } from "@/shared/components/app-shell";
import { api } from "@/trpc/client";
import { queryClient } from "@/shared/lib/query-client";
import { syncLanguageFromUser } from "@/i18n";

export const Route = createFileRoute("/_app")({
  beforeLoad: async () => {
    // Guard: only a signed-in user may render the shell. auth.me is cached
    // here so the Rail/useAuth render without a loading state.
    let me: Awaited<ReturnType<typeof probeMe>>;
    try {
      me = await probeMe();
    } catch (err) {
      // Offline cold launch (2dn.15): the precached shell must render with
      // the offline banner, not the bare error screen. Render with user
      // null — auth state is unknowable until the connection returns, and
      // every data query fails honestly against the banner. Online
      // failures keep the root error component's retry path.
      if (typeof navigator !== "undefined" && navigator.onLine) throw err;
      return { user: null };
    }
    if (me === null) throw redirect({ to: "/login" });
    // Detection order (raz.25): the user profile's ui_language wins over
    // localStorage and navigator. AWAITED so the first paint is already in
    // the user's language — i18next applies the change after an async
    // resource load, and a fire-and-forget call would let the shell render
    // in the detected language first (English flash on a Polish profile).
    // Skipped for the offline null-user branch above: syncLanguageFromUser
    // with no row would force the "en" default over the stored preference.
    await syncLanguageFromUser(me.uiLanguage);
    return { user: me };
  },
  component: AppShell,
});

/** auth.me with revalidation — cache hits would otherwise mask a
 * server-side revocation forever. Shared with the "/" redirect. */
async function probeMe() {
  return queryClient.ensureQueryData({
    ...api.auth.me.queryOptions(),
    // ensureQueryData returns cached data without refetching regardless of
    // staleTime — without this a server-side revocation leaves the guard
    // passing from cache forever.
    revalidateIfStale: true,
  });
}
