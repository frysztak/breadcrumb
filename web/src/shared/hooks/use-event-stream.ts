import { useEffect } from "react";
import { useRouter } from "@tanstack/react-router";

import { api } from "@/trpc/client";
import { queryClient } from "@/shared/lib/query-client";
import { useUiStore } from "@/shared/lib/ui-store";

/**
 * Live-update plumbing (raz.24 #5): one subscription to events.stream, kept
 * alive by EventSource auto-reconnect. Event handling is the contract for
 * raz.14 — when the LISTEN/NOTIFY bridge emits job_status/notification
 * events, this hook invalidates the matching query keys and bumps the
 * notification badge. The API currently emits heartbeats only, so this is
 * inert-but-wired until then.
 *
 * Invalidation uses pathFilter() rather than a bare string key: tRPC query
 * keys are [["jobs","list"],{type:"query"}] — a ["jobs"] string never
 * partial-matches, and nothing fails loudly when it silently doesn't.
 */
export function useEventStream() {
  const router = useRouter();
  const bumpUnread = useUiStore((s) => s.bumpUnread);

  useEffect(() => {
    const { subscribe } = api.events.stream.subscriptionOptions(undefined);
    const subscription = subscribe({
      onStarted: () => console.debug("[events] stream connected"),
      onConnectionStateChange: (state) => {
        if (state.state === "connecting") {
          console.debug("[events] stream connecting");
        } else if (state.state === "idle") {
          // Stream stopped without an error (defence-in-depth: some close
          // paths deliver a clean completion, not onError). Probe auth.me —
          // if the session is gone, bounce to /login.
          void queryClient
            .fetchQuery({ ...api.auth.me.queryOptions(), staleTime: 0 })
            .then((me) => {
              if (me === null) {
                queryClient.setQueryData(api.auth.me.queryKey(), null);
                void router.navigate({ to: "/login" });
              }
            })
            .catch(() => {});
        }
      },
      onData: (event) => {
        switch (event.type) {
          case "job_status":
            queryClient.invalidateQueries(api.jobs.pathFilter());
            break;
          case "notification":
            queryClient.invalidateQueries(api.notifications.pathFilter());
            bumpUnread();
            break;
          case "heartbeat":
            break;
        }
      },
      onError: (error) => {
        console.warn("[events] stream error", error);
        // The session died mid-stream (revoked in another tab, expired, or
        // the server restarted). EventSource would keep reconnecting on
        // backoff and get UNAUTHORIZED every time — bounce to login once
        // instead of looping forever in a backgrounded tab.
        if (
          error.data?.code === "UNAUTHORIZED" ||
          error.data?.appCode === "UNAUTHORIZED" ||
          error.data?.httpStatus === 401
        ) {
          queryClient.setQueryData(api.auth.me.queryKey(), null);
          void router.navigate({ to: "/login" });
        }
      },
    });
    return () => subscription.unsubscribe();
  }, [bumpUnread, router]);
}
