import { useSyncExternalStore } from "react";

/**
 * Online status for the offline shell notice (breadcrumb-2dn.15 #5).
 * navigator.onLine + the online/offline window events, via
 * useSyncExternalStore so the banner flips the moment connectivity changes.
 */
function subscribe(callback: () => void): () => void {
  window.addEventListener("online", callback);
  window.addEventListener("offline", callback);
  return () => {
    window.removeEventListener("online", callback);
    window.removeEventListener("offline", callback);
  };
}

export function useOnline(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => navigator.onLine,
    // SSR/initial value: assume online; the first event corrects it.
    () => true,
  );
}
