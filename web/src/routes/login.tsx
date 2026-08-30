import { useEffect } from "react";
import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";

import { LoginPage } from "@/features/auth/login";
import { api } from "@/trpc/client";
import { queryClient } from "@/shared/lib/query-client";

export const Route = createFileRoute("/login")({
  validateSearch: (search: Record<string, unknown>): { oidc?: "error" } =>
    search.oidc === "error" ? { oidc: "error" } : {},
  beforeLoad: async () => {
    const [me] = await Promise.all([
      queryClient.ensureQueryData({
        ...api.auth.me.queryOptions(),
        // ensureQueryData returns cached data without refetching regardless of
        // staleTime — without this a server-side revocation leaves the guard
        // passing from cache forever.
        revalidateIfStale: true,
      }),
      // Which sign-in methods this instance offers decides the whole card, so
      // resolve it here rather than letting the password form flash on an
      // OIDC-only deployment.
      queryClient.ensureQueryData(api.auth.oidcConfig.queryOptions()),
    ]);
    if (me) throw redirect({ to: "/library" });
  },
  component: LoginRoute,
});

export function LoginRoute() {
  const { oidc } = Route.useSearch();
  const router = useRouter();

  // Show the callback failure once, then remove it so a reload or later visit
  // does not repeat a stale OIDC error.
  useEffect(() => {
    if (oidc === "error") {
      void router.navigate({ to: "/login", search: {}, replace: true });
    }
  }, [oidc, router]);

  return <LoginPage oidcFailed={oidc === "error"} />;
}
