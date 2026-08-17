import { createFileRoute, redirect } from "@tanstack/react-router";

import { AdminPage } from "@/features/admin";

export const Route = createFileRoute("/_app/admin")({
  beforeLoad: ({ context }) => {
    // Guard: the shell (_app) verified a signed-in user; only admins may
    // reach this subtree. Offline cold launches carry a null user (2dn.15)
    // — role is unverifiable without the row, so they go to the library
    // like any non-admin.
    if (context.user?.role !== "admin") throw redirect({ to: "/library" });
  },
  component: AdminPage,
});
