const INSTAGRAM_HOSTS = new Set(["instagram.com", "www.instagram.com"]);

const MEDIA_PATH =
  /^\/(?:([^/?#]+)\/)?(p|reel|reels|tv)\/([A-Za-z0-9_-]+)\/?$/i;

export interface InstagramMediaUrl {
  /** Canonical URL accepted by yt-dlp, with tracking data removed. */
  canonicalUrl: string;
  /** Instagram media shortcode. */
  shortcode: string;
  kind: "p" | "reel" | "tv";
}

/**
 * Recognises Instagram post/video URLs that yt-dlp's Instagram extractor can
 * handle. Profile, story, audio, hashtag and generic instagram.com URLs stay on
 * the ordinary web-import path. The optional username segment is discarded so
 * `/chef/reel/ABC` and `/reel/ABC?igsh=...` dedupe to one source URL.
 *
 * `/share/...` links are deliberately rejected: their token is not the media
 * shortcode. They need redirect resolution before they can be canonicalised.
 */
export function instagramMediaUrl(raw: string): InstagramMediaUrl | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (!INSTAGRAM_HOSTS.has(url.hostname.toLowerCase())) return null;

  const match = MEDIA_PATH.exec(url.pathname);
  if (match === null || match[3] === undefined || match[2] === undefined) {
    return null;
  }
  if (match[1]?.toLowerCase() === "share") return null;

  const rawKind = match[2].toLowerCase();
  const kind = rawKind === "reels" ? "reel" : rawKind;
  if (kind !== "p" && kind !== "reel" && kind !== "tv") return null;

  const shortcode = match[3];
  return {
    canonicalUrl: `https://www.instagram.com/${kind}/${shortcode}/`,
    shortcode,
    kind,
  };
}

export function isInstagramMediaUrl(raw: string): boolean {
  return instagramMediaUrl(raw) !== null;
}
