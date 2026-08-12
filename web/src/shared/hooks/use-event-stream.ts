import { useEffect, useRef, useState } from "react";
import { useRouter } from "@tanstack/react-router";

import { api } from "@/trpc/client";
import { queryClient } from "@/shared/lib/query-client";

/**
 * Live-update plumbing (raz.24 #5): one subscription to events.stream. Event
 * handling is the contract for raz.14 — when the LISTEN/NOTIFY bridge emits
 * job_status/notification events, this hook invalidates matching query keys.
 * The rail derives its exact unread and review counts from those invalidated
 * queries, so it never drifts from a local increment after reconnecting.
 *
 * The server's per-user seq rides in event.data (rather than the SSE id). On a
 * reconnect we explicitly resubscribe with afterId, which replays any missed
 * committed events before listening live again.
 *
 * Invalidation uses pathFilter() rather than a bare string key: tRPC query
 * keys are [["jobs","list"],{type:"query"}] — a ["jobs"] string never
 * partial-matches, and nothing fails loudly when it silently doesn't.
 */
export function useEventStream() {
  const router = useRouter();
  const lastEventId = useRef<string | undefined>(undefined);
  const hasConnected = useRef(false);
  const [reconnectRevision, setReconnectRevision] = useState(0);

  useEffect(() => {
    let disposed = false;
    const { subscribe } = api.events.stream.subscriptionOptions(
      lastEventId.current === undefined ? {} : { afterId: lastEventId.current },
    );
    const subscription = subscribe({
      onStarted: () => {
        hasConnected.current = true;
        console.debug("[events] stream connected");
      },
      onConnectionStateChange: (state) => {
        if (state.state === "connecting") {
          console.debug("[events] stream connecting");
          // httpSubscriptionLink retries using its original input. Restart the
          // operation once it loses an established connection so afterId uses
          // the newest seq captured below; the server then replays the gap.
          if (hasConnected.current && !disposed) {
            hasConnected.current = false;
            setReconnectRevision((revision) => revision + 1);
          }
        } else if (state.state === "idle" && !disposed) {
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
        if (event.seq !== undefined) lastEventId.current = event.seq;
        switch (event.type) {
          case "job_status":
            queryClient.invalidateQueries(api.jobs.pathFilter());
            break;
          case "notification":
            queryClient.invalidateQueries(api.notifications.pathFilter());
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
    return () => {
      disposed = true;
      subscription.unsubscribe();
    };
  }, [reconnectRevision, router]);
}
