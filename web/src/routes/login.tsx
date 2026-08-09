import { createFileRoute, redirect } from "@tanstack/react-router";

import { LoginPage } from "@/features/auth/login";
import { api } from "@/trpc/client";
import { queryClient } from "@/shared/lib/query-client";

export const Route = createFileRoute("/login")({
  beforeLoad: async () => {
    const me = await queryClient.ensureQueryData({
      ...api.auth.me.queryOptions(),
      // ensureQueryData returns cached data without refetching regardless of
      // staleTime — without this a server-side revocation leaves the guard
      // passing from cache forever.
      revalidateIfStale: true,
    });
    if (me) throw redirect({ to: "/library" });
  },
  component: LoginPage,
});
