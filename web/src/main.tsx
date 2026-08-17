import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { createRouter, RouterProvider } from "@tanstack/react-router";

import "@fontsource-variable/figtree/wght.css";
import "@fontsource-variable/newsreader/wght.css";
import "@fontsource-variable/newsreader/wght-italic.css";
import "@fontsource-variable/jetbrains-mono/wght.css";

import { routeTree } from "./routeTree.gen";
import { queryClient } from "@/shared/lib/query-client";
// Side effect: initialise i18next (ICU, en/pl resources, language
// detection) before the first render — the shell and features translate
// through this instance (breadcrumb-raz.25).
import "./i18n";
// Side effect: capture Chromium's beforeinstallprompt (2dn.15) — the event
// fires once per load and must be parked before the settings screen reads it.
import { initInstallPrompt } from "@/features/pwa/install-prompt";
import "./styles/app.css";

initInstallPrompt();

const router = createRouter({
  routeTree,
  context: { queryClient },
  defaultPreload: "intent",
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
