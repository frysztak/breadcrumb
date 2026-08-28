/// <reference lib="webworker" />
/**
 * Breadcrumb service worker (breadcrumb-2dn.15). Built by vite-plugin-pwa
 * (strategies: "injectManifest" — a custom file, because the OS share target
 * needs a fetch handler workbox's generateSW cannot express).
 *
 * Responsibilities, in order:
 *   1. Precache the app shell — a COLD OFFLINE LAUNCH renders the shell
 *      (fonts, JS, CSS, index.html). Recipe data is NOT offline-cached in
 *      Phase 1: every /api/ and /trpc/ request goes to the network and the
 *      UI shows an offline notice when it cannot reach the server.
 *   2. Offline navigation fallback to the precached index.html.
 *   3. The share-target capture path: a POST /share NAVIGATION (the OS share
 *      sheet opening the installed app) is forwarded to the server's
 *      multipart capture route, and the window is redirected to
 *      /share/ack?jobId=… — the same acknowledgement a direct (no-SW)
 *      server 303 produces.
 *   4. Prompt-mode updates: registration is left to the app
 *      (virtual:pwa-register, injectRegister: false). The UI shows the
 *      update toast and calls updateServiceWorker(), which posts
 *      SKIP_WAITING — answered below.
 */
import { navigationDenylist } from "./features/pwa/navigation-denylist";
import {
  cleanupOutdatedCaches,
  createHandlerBoundToURL,
  precacheAndRoute,
} from "workbox-precaching";
import { NavigationRoute, registerRoute } from "workbox-routing";

declare let self: ServiceWorkerGlobalScope & typeof globalThis;

// Prompt-mode handshake: the update toast's "Reload" posts SKIP_WAITING.
self.addEventListener("message", (event) => {
  if (event.data?.type === "SKIP_WAITING") {
    void self.skipWaiting();
  }
});

cleanupOutdatedCaches();

// The precache manifest is injected into the built file by vite-plugin-pwa.
precacheAndRoute(self.__WB_MANIFEST);

// App-shell fallback for offline navigations. Never cache API/trpc traffic:
// recipe reads need connectivity in Phase 1 (DESIGN §8 — "honest offline
// banner rather than silent failure").
registerRoute(
  new NavigationRoute(createHandlerBoundToURL("/index.html"), {
    denylist: navigationDenylist,
  }),
);

// OS share target (T11, UI_DESIGN §8.2). NavigationRoute is GET-only, so
// this POST navigation is ours alone. Guarded on request.mode === "navigate"
// so the SW's own forwarding fetch cannot recurse.
self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (
    request.method !== "POST" ||
    url.pathname !== "/share" ||
    request.mode !== "navigate"
  ) {
    return;
  }
  event.respondWith(handleShare(request, url));
});

interface ShareJsonResponse {
  importJobId?: string;
  error?: string;
}

async function handleShare(request: Request, url: URL): Promise<Response> {
  // Forward the multipart payload to the server's capture route in JSON mode
  // (the SW needs the created job id in the body — a same-origin
  // opaqueredirect hides the Location header). The session cookie rides
  // along: the request came from the installed app's origin.
  const headers = new Headers(request.headers);
  headers.delete("content-length"); // forbidden in a constructed fetch
  try {
    url.searchParams.set("respond", "json");
    const response = await fetch(url, {
      method: "POST",
      headers,
      // request.body is a ReadableStream: without duplex: "half" the fetch
      // constructor throws before any request is sent, turning every
      // SW-handled share into error=network. (The webworker lib's RequestInit
      // predates duplex, hence the cast.)
      body: request.body,
      duplex: "half",
      credentials: "include",
    } as RequestInit);
    const payload = (await response.json()) as ShareJsonResponse;
    if (response.ok && payload.importJobId) {
      return Response.redirect(
        `/share/ack?jobId=${encodeURIComponent(payload.importJobId)}`,
        303,
      );
    }
    if (response.status === 401) {
      // Not signed in — the app window shows the login screen.
      return Response.redirect("/login", 303);
    }
    return Response.redirect(
      `/share/ack?error=${encodeURIComponent(payload.error ?? "server")}`,
      303,
    );
  } catch {
    // Server unreachable (offline share). The shell renders from precache;
    // the ack page explains that the capture could not be saved.
    return Response.redirect("/share/ack?error=network", 303);
  }
}
