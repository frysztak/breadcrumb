import { describe, expect, it } from "vitest";

import { relativeTime, sourceLabel, type InboxJob } from "./index";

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
  it("uses the URL host rather than a long source path", () => {
    expect(sourceLabel(job({}), translate)).toBe("www.example.com");
  });

  it("uses translated source labels for non-URL imports", () => {
    expect(
      sourceLabel(job({ inputKind: "text", inputRef: null }), translate),
    ).toBe("inbox:source.text");
  });

  it("formats timestamps relatively", () => {
    expect(relativeTime(new Date(Date.now() - 60_000), "en")).toMatch(
      /minute ago/,
    );
  });
});
