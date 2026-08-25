import { describe, expect, it } from "vitest";

import {
  createdByLabel,
  relativeTime,
  sourceLabel,
  type InboxJob,
} from "./index";

const translate = (key: string) => key;

function job(overrides: Partial<InboxJob>): InboxJob {
  return {
    id: "job",
    inputKind: "url",
    inputRef: "https://www.example.com/recipes/soup",
    blobId: null,
    status: "queued",
    step: "fetch",
    lastError: null,
    recipeId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

describe("import inbox view helpers", () => {
  it("labels URL imports with host and path (screen 2a)", () => {
    expect(sourceLabel(job({}), translate)).toBe(
      "www.example.com/recipes/soup",
    );
  });

  it("drops a bare trailing slash from the URL label", () => {
    expect(
      sourceLabel(job({ inputRef: "https://example.com/soup/" }), translate),
    ).toBe("example.com/soup");
    expect(
      sourceLabel(job({ inputRef: "https://example.com/" }), translate),
    ).toBe("example.com");
  });

  it("labels URL-backed video imports with their Instagram path", () => {
    expect(
      sourceLabel(
        job({
          inputKind: "video",
          inputRef: "https://www.instagram.com/reel/RECIPE/",
        }),
        translate,
      ),
    ).toBe("www.instagram.com/reel/RECIPE");
  });

  it("uses translated source labels for non-URL imports", () => {
    expect(
      sourceLabel(job({ inputKind: "text", inputRef: null }), translate),
    ).toBe("inbox:source.text");
  });

  it("localizes the current-user attribution without changing named users", () => {
    const translate = (key: string) =>
      key === "recipe:detail.you" ? "Ciebie" : key;

    expect(createdByLabel("You", translate)).toBe("Ciebie");
    expect(createdByLabel("Ola", translate)).toBe("Ola");
    expect(createdByLabel(null, translate)).toBeNull();
  });

  it("formats timestamps relatively", () => {
    expect(relativeTime(new Date(Date.now() - 60_000), "en")).toMatch(
      /minute ago/,
    );
  });
});
