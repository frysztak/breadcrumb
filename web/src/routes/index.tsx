import { createFileRoute, redirect } from "@tanstack/react-router";

import { api } from "@/trpc/client";
import { queryClient } from "@/shared/lib/query-client";

export const Route = createFileRoute("/")({
  beforeLoad: async () => {
    let me: Awaited<ReturnType<typeof probeMe>>;
    try {
      me = await probeMe();
    } catch (err) {
      // Offline cold launch (2dn.15): "/" is the manifest start_url, so it
      // is exactly where an offline cold start lands. Fall through to the
      // library — _app's guard renders the precached shell with the offline
      // banner. Online failures keep the root error component.
      if (typeof navigator !== "undefined" && navigator.onLine) throw err;
      throw redirect({ to: "/library" });
    }
    throw redirect({ to: me ? "/library" : "/login" });
  },
  component: () => null,
});

/** Same revalidating auth.me probe as routes/_app.tsx (keep the two
 * entry-point guards on one contract). */
async function probeMe() {
  return queryClient.ensureQueryData({
    ...api.auth.me.queryOptions(),
    revalidateIfStale: true,
  });
}
