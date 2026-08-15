/** Tracking keys that do not identify a source recipe. Lowercase before use. */
const TRACKING_PARAMS = new Set(["fbclid", "gclid", "ref", "mc_cid"]);

/**
 * Stable URL key for source-only import dedupe:
 * - host is lowercase and leading `www.` is removed;
 * - fragments and tracking query parameters are discarded;
 * - path case is deliberately retained (servers may distinguish it);
 * - a non-root trailing slash is removed.
 *
 * The protocol, port and meaningful query parameters remain part of the key:
 * they can select different resources on a valid web origin.
 */
export function normaliseUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;

  url.hostname = url.hostname.toLowerCase().replace(/^www\./, "");
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) {
    const normalisedKey = key.toLowerCase();
    if (
      normalisedKey.startsWith("utm_") ||
      TRACKING_PARAMS.has(normalisedKey)
    ) {
      url.searchParams.delete(key);
    }
  }
  if (url.pathname.length > 1 && url.pathname.endsWith("/")) {
    url.pathname = url.pathname.slice(0, -1);
  }
  return url.toString();
}
