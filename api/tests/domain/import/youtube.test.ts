import { describe, expect, it } from "vitest";

import {
  isYouTubeVideoUrl,
  youtubeVideoUrl,
} from "../../../src/domain/import/youtube.js";

describe("youtubeVideoUrl", () => {
  it.each([
    [
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123",
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    ],
    [
      "https://youtu.be/dQw4w9WgXcQ?si=tracking&t=10",
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    ],
    [
      "https://www.youtu.be/dQw4w9WgXcQ",
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    ],
    [
      "https://www.youtube.com/shorts/dQw4w9WgXcQ",
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    ],
    [
      "https://www.youtube.com/embed/dQw4w9WgXcQ",
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    ],
    [
      "https://www.youtube.com/live/dQw4w9WgXcQ",
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    ],
  ])("canonicalises %s", (input, canonicalUrl) => {
    expect(youtubeVideoUrl(input)).toMatchObject({
      canonicalUrl,
      videoId: "dQw4w9WgXcQ",
    });
    expect(isYouTubeVideoUrl(input)).toBe(true);
  });

  it.each([
    "https://www.youtube.com/playlist?list=PL123",
    "https://www.youtube.com/channel/UC1234567890",
    "https://www.youtube.com/watch?v=bad.id",
    "https://www.youtube.com/watch",
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ&v=other",
    "https://youtube.com:8443/watch?v=dQw4w9WgXcQ",
    "ftp://www.youtube.com/watch?v=dQw4w9WgXcQ",
    "not a URL",
  ])("rejects non-video URL %s", (input) => {
    expect(youtubeVideoUrl(input)).toBeNull();
    expect(isYouTubeVideoUrl(input)).toBe(false);
  });
});
