import { instagramMediaUrl } from "./instagram.js";
import { youtubeVideoUrl } from "./youtube.js";

/** Tracking keys that do not identify a source recipe. Lowercase before use. */
const TRACKING_PARAMS = new Set([
  "fbclid",
  "gclid",
  "ref",
  "mc_cid",
  "igsh",
  "igshid",
]);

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
  // Instagram permits the same media URL with a username prefix, singular or
  // plural `reel(s)`, and share-tracking query values. YouTube likewise has
  // watch, Shorts, embed, live, and short-link forms. Canonicalise both before
  // the generic URL rules so ingest-time dedupe catches all variants.
  const instagram = instagramMediaUrl(raw);
  if (instagram !== null) return instagram.canonicalUrl;
  const youtube = youtubeVideoUrl(raw);
  if (youtube !== null) return youtube.canonicalUrl;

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
