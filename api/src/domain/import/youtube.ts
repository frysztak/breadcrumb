const YOUTUBE_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be",
  "www.youtu.be",
]);

// Keep the perimeter syntax-only; yt-dlp remains authoritative for whether an
// otherwise well-formed id exists. This also keeps test/deep-link variants
// from being misclassified as ordinary web pages before yt-dlp sees them.
const VIDEO_ID = /^[A-Za-z0-9_-]+$/;

export interface YouTubeVideoUrl {
  /** Canonical single-video URL accepted by yt-dlp. */
  canonicalUrl: string;
  /** YouTube video id extracted from the URL. */
  videoId: string;
}

/**
 * Recognises direct YouTube video URLs and canonicalises their common forms:
 * watch, Shorts, embed, live, and youtu.be links. Playlist/channel/search
 * pages are deliberately not treated as recipe video captures.
 */
export function youtubeVideoUrl(raw: string): YouTubeVideoUrl | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username !== "" || url.password !== "") return null;

  const host = url.hostname.toLowerCase();
  if (!YOUTUBE_HOSTS.has(host) || url.port !== "") return null;

  const videoId =
    host === "youtu.be" || host === "www.youtu.be"
      ? singlePathSegment(url.pathname)
      : youtubeVideoId(url);
  if (videoId === null || !VIDEO_ID.test(videoId)) return null;

  return {
    canonicalUrl: `https://www.youtube.com/watch?v=${videoId}`,
    videoId,
  };
}

export function isYouTubeVideoUrl(raw: string): boolean {
  return youtubeVideoUrl(raw) !== null;
}

function youtubeVideoId(url: URL): string | null {
  if (url.pathname.toLowerCase() === "/watch") {
    const values = url.searchParams.getAll("v");
    return values.length === 1 ? values[0]! : null;
  }

  const match = /^\/(?:shorts|embed|live)\/([^/?#]+)\/?$/i.exec(url.pathname);
  return match?.[1] ?? null;
}

function singlePathSegment(pathname: string): string | null {
  const match = /^\/([^/?#]+)\/?$/.exec(pathname);
  return match?.[1] ?? null;
}
