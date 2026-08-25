import { describe, expect, it } from "vitest";

import {
  parseVideoSourceMetadata,
  videoReaderText,
} from "../../../src/domain/import/video-text.js";

describe("video source text", () => {
  it("keeps caption and transcript separately labelled", () => {
    expect(
      videoReaderText(
        "Ingredients: 2 eggs and 100 g flour",
        "Whisk the eggs, add flour, and bake for twenty minutes.",
      ),
    ).toBe(
      "Instagram caption:\nIngredients: 2 eggs and 100 g flour\n\n" +
        "Spoken audio transcript:\nWhisk the eggs, add flour, and bake for twenty minutes.",
    );
  });

  it("uses either source alone and rejects two empty sources", () => {
    expect(videoReaderText("  caption only  ", null)).toBe(
      "Instagram caption:\ncaption only",
    );
    expect(videoReaderText(null, " transcript only ")).toBe(
      "Spoken audio transcript:\ntranscript only",
    );
    expect(videoReaderText(" ", null)).toBeNull();
  });
});

describe("parseVideoSourceMetadata", () => {
  it("accepts the persisted Instagram metadata subset", () => {
    expect(
      parseVideoSourceMetadata({
        platform: "instagram",
        id: "ABC",
        caption: " Recipe ",
        hasAudio: true,
        unrelated: "ignored",
      }),
    ).toMatchObject({
      platform: "instagram",
      id: "ABC",
      caption: "Recipe",
      hasAudio: true,
    });
  });

  it("rejects unrelated structured data", () => {
    expect(parseVideoSourceMetadata({ "@type": "Recipe" })).toBeNull();
  });
});
