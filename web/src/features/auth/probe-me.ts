import { api } from "@/trpc/client";
import { queryClient } from "@/shared/lib/query-client";

/** Revalidate auth.me so route guards cannot trust a stale revoked session. */
export async function probeMe() {
  return queryClient.ensureQueryData({
    ...api.auth.me.queryOptions(),
    revalidateIfStale: true,
  });
}
