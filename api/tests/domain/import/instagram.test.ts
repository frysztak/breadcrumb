import { describe, expect, it } from "vitest";

import {
  instagramMediaUrl,
  isInstagramMediaUrl,
} from "../../../src/domain/import/instagram.js";

describe("instagramMediaUrl", () => {
  it.each([
    [
      "https://www.instagram.com/reel/ABC_def-12/?igsh=tracking#fragment",
      "https://www.instagram.com/reel/ABC_def-12/",
    ],
    [
      "https://instagram.com/reels/ABC123/",
      "https://www.instagram.com/reel/ABC123/",
    ],
    [
      "https://www.instagram.com/chef.name/reel/ABC123/",
      "https://www.instagram.com/reel/ABC123/",
    ],
    ["http://instagram.com/p/POST_1", "https://www.instagram.com/p/POST_1/"],
    [
      "https://instagram.com/tv/IGTV-1/",
      "https://www.instagram.com/tv/IGTV-1/",
    ],
  ])("canonicalises %s", (input, canonicalUrl) => {
    expect(instagramMediaUrl(input)).toMatchObject({ canonicalUrl });
    expect(isInstagramMediaUrl(input)).toBe(true);
  });

  it.each([
    "https://example.com/reel/ABC/",
    "https://www.instagram.com/chef/",
    "https://www.instagram.com/stories/chef/123/",
    "https://www.instagram.com/reels/audio/123/",
    "https://www.instagram.com/share/reel/NOT_A_SHORTCODE/",
    "ftp://www.instagram.com/reel/ABC/",
    "not a URL",
  ])("rejects non-media URL %s", (input) => {
    expect(instagramMediaUrl(input)).toBeNull();
    expect(isInstagramMediaUrl(input)).toBe(false);
  });
});
