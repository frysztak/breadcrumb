import "@testing-library/jest-dom/vitest";
// testing-library auto-cleanup needs vitest globals (not enabled here):
// register it explicitly so each test starts from a clean DOM.
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

afterEach(cleanup);

// jsdom ships no matchMedia, and useIsMobile (and the shadcn Sidebar under
// it) calls it on mount. Report desktop: every component test that does not
// say otherwise is describing the desktop layout.
if (typeof window !== "undefined" && window.matchMedia === undefined) {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
}
