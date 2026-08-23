import { createFileRoute, redirect } from "@tanstack/react-router";

import { probeMe } from "@/features/auth/probe-me";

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
