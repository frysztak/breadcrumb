import { createFileRoute, redirect } from "@tanstack/react-router";

import { AdminPage } from "@/features/admin";

export const Route = createFileRoute("/_app/admin")({
  beforeLoad: ({ context }) => {
    // Guard: the shell (_app) verified a signed-in user; only admins may
    // reach this subtree.
    if (context.user.role !== "admin") throw redirect({ to: "/library" });
  },
  component: AdminPage,
});
