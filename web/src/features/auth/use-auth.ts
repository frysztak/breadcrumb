import { useQuery } from "@tanstack/react-query";

import { api } from "@/trpc/client";

/** Current signed-in user, or null while signed out. The route guard
 * (routes/_app.tsx) prefetches auth.me in beforeLoad, so this hook's query
 * is already cached by the time the shell renders — no flash of the login
 * state inside the app. */
export function useAuth() {
  const query = useQuery(api.auth.me.queryOptions());
  return { user: query.data ?? null, isPending: query.isPending };
}

/** Wire shape of the signed-in user (what auth.me resolves to). */
export type AuthUser = NonNullable<ReturnType<typeof useAuth>["user"]>;
