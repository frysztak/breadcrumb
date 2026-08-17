import { createFileRoute } from "@tanstack/react-router";

import { ShareAckPage } from "@/features/share/ack-page";

/**
 * Share acknowledgement (breadcrumb-2dn.15): the OS share sheet's POST
 * /share 303s here (server) or the service worker redirects here. Standalone
 * — outside the auth-guarded _app shell, so the page renders for a cold
 * share launch and for offline error shares (precached shell).
 */
export const Route = createFileRoute("/share/ack")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { jobId?: string; error?: string } => ({
    jobId: typeof search.jobId === "string" ? search.jobId : undefined,
    error: typeof search.error === "string" ? search.error : undefined,
  }),
  component: ShareAckRoute,
});

function ShareAckRoute() {
  const { error } = Route.useSearch();
  return <ShareAckPage error={error} />;
}
