import { create } from "zustand";

/**
 * Install prompt capture (breadcrumb-2dn.15 #7, UI_DESIGN §8.3).
 *
 * Chromium fires `beforeinstallprompt` once per page load when the app is
 * installable (manifest + SW + engagement). The event must be captured when
 * it fires — it cannot be re-triggered — and `prompt()` must run in the same
 * user gesture that opens it, so the event is parked in this store until the
 * settings screen's install button is clicked.
 *
 * iOS Safari never fires the event: canInstall stays false and the UI shows
 * the manual instructions instead (Safari's "Add to Home Screen" does NOT
 * enable the OS share target there — see the settings card).
 */

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

interface InstallPromptState {
  /** The parked Chromium event; null until captured (never on iOS). */
  deferredPrompt: BeforeInstallPromptEvent | null;
  canInstall: boolean;
  installed: boolean;
  /** True after a successful prompt → userChoice accepted (also fired by
   * the appinstalled event for menu-driven installs). */
  setDeferredPrompt: (event: BeforeInstallPromptEvent) => void;
  markInstalled: () => void;
  /**
   * Shows the install prompt. Must be called from a click handler.
   * Resolves true when the user accepts; false when they dismiss.
   */
  promptInstall: () => Promise<boolean>;
}

export const useInstallPromptStore = create<InstallPromptState>((set, get) => ({
  deferredPrompt: null,
  canInstall: false,
  installed: false,
  setDeferredPrompt: (event) =>
    set({ deferredPrompt: event, canInstall: true }),
  markInstalled: () => set({ installed: true, canInstall: false }),
  promptInstall: async () => {
    const { deferredPrompt } = get();
    if (deferredPrompt === null) return false;
    await deferredPrompt.prompt();
    const choice = await deferredPrompt.userChoice;
    if (choice.outcome === "accepted") {
      set({ installed: true, canInstall: false });
      return true;
    }
    return false;
  },
}));

/** Registers the window listeners once, at app boot (imported by main.tsx). */
export function initInstallPrompt(): void {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) return;

  window.addEventListener("beforeinstallprompt", (event) => {
    // The default Chromium mini-infobar competes with our own affordance —
    // suppress it and show the settings install button instead.
    event.preventDefault();
    useInstallPromptStore
      .getState()
      .setDeferredPrompt(event as BeforeInstallPromptEvent);
  });

  window.addEventListener("appinstalled", () => {
    useInstallPromptStore.getState().markInstalled();
  });
}
