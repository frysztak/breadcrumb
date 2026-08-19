import { hostPermissionPattern } from "./url.js";

function requestOrigin(origin: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    chrome.permissions.request({ origins: [origin] }, (granted) => {
      if (chrome.runtime.lastError !== undefined) {
        reject(new Error("host permission could not be requested"));
        return;
      }
      resolve(granted);
    });
  });
}

/**
 * Requests only the configured instance origin. Call this directly from a
 * button handler: permissions.request must retain that user gesture.
 */
export async function ensureHostPermission(baseUrl: string): Promise<void> {
  const origin = hostPermissionPattern(baseUrl);
  if (!(await requestOrigin(origin))) {
    throw new Error("host permission was not granted");
  }
}

/** Best-effort cleanup when the user switches to another instance. */
export function removeHostPermission(baseUrl: string): Promise<void> {
  const origin = hostPermissionPattern(baseUrl);
  return new Promise((resolve) => {
    chrome.permissions.remove({ origins: [origin] }, () => resolve());
  });
}
