import { describe, expect, it } from "vitest";

import { normaliseUrl } from "../../../src/domain/import/normalise-url.js";

describe("normaliseUrl", () => {
  it("collapses host case, www, tracking params, fragments, and trailing slash", () => {
    expect(
      normaliseUrl(
        "HTTPS://WWW.Example.COM/Recipes/Bigos/?utm_source=share&fbclid=x#ingredients",
      ),
    ).toBe("https://example.com/Recipes/Bigos");
  });

  it("drops every supported tracking parameter without losing meaningful query values", () => {
    expect(
      normaliseUrl(
        "https://www.example.com/a/?utm_campaign=spring&gclid=ad&ref=newsletter&mc_cid=mail&servings=4",
      ),
    ).toBe("https://example.com/a?servings=4");
  });

  it("canonicalises equivalent Instagram media links", () => {
    expect(
      normaliseUrl(
        "https://www.instagram.com/a_chef/reels/ABC_123/?igsh=share-token",
      ),
    ).toBe("https://www.instagram.com/reel/ABC_123/");
    expect(normaliseUrl("https://instagram.com/reel/ABC_123/")).toBe(
      "https://www.instagram.com/reel/ABC_123/",
    );
  });

  it("canonicalises equivalent YouTube video links", () => {
    expect(
      normaliseUrl("https://m.youtube.com/shorts/dQw4w9WgXcQ?si=tracking#t=10"),
    ).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    expect(
      normaliseUrl("https://youtu.be/dQw4w9WgXcQ?list=playlist&t=10"),
    ).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  });

  it("keeps path case, protocol, port, and root slash significant", () => {
    expect(normaliseUrl("https://example.com/Recipe")).toBe(
      "https://example.com/Recipe",
    );
    expect(normaliseUrl("https://example.com/recipe")).toBe(
      "https://example.com/recipe",
    );
    expect(normaliseUrl("http://example.com:8080/")).toBe(
      "http://example.com:8080/",
    );
  });

  it("returns null for malformed and non-web URLs", () => {
    expect(normaliseUrl("not a url")).toBeNull();
    expect(normaliseUrl("file:///etc/passwd")).toBeNull();
  });
});
