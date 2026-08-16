import { describe, expect, it } from "vitest";

import { normaliseTagName } from "../../../src/domain/tags/normalise.js";

/**
 * breadcrumb-raz.17 acceptance, normalisation side (domain/tags/normalise.ts).
 * The issue's Polish fixtures: "Obiad", "obiad", "OBIAD " all fold to
 * "obiad", and "śniadanie" folds to "sniadanie".
 */
describe("tag-name normalisation", () => {
  it("folds Polish case, accents and whitespace to one key", () => {
    const cases: Array<[string, string]> = [
      ["Obiad", "obiad"],
      ["obiad", "obiad"],
      ["OBIAD ", "obiad"],
      ["śniadanie", "sniadanie"],
      ["Śniadanie", "sniadanie"],
      ["Kolacja", "kolacja"],
      // Inner whitespace collapses; leading/trailing trims.
      ["  Obiad   na   szybko ", "obiad na szybko"],
      // Ł/ł has no NFD/NFKD decomposition — the explicit map handles it.
      ["Łosoś", "losos"],
      // NFKD compatibility fold (ﬁ ligature -> fi), beyond plain NFD.
      ["ﬁlet", "filet"],
    ];
    for (const [input, expected] of cases) {
      expect(normaliseTagName(input), input).toBe(expected);
    }
  });

  it("maps variants of one name to the same key", () => {
    expect(normaliseTagName("śniadanie")).toBe(normaliseTagName("sniadanie"));
    expect(normaliseTagName("Obiad")).toBe(normaliseTagName("obiad"));
    expect(normaliseTagName("OBIAD ")).toBe(normaliseTagName(" obiad"));
  });

  it("folds the empty/whitespace name to an empty string", () => {
    expect(normaliseTagName("   ")).toBe("");
  });
});
