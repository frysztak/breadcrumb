import { describe, expect, it } from "vitest";

import { normalise } from "../../../src/domain/foods/normalise.js";

describe("normalise (T8 step 1)", () => {
  it("lowercases", () => {
    expect(normalise("Pomidor")).toBe("pomidor");
  });

  it("accent-folds combining marks and ł", () => {
    expect(normalise("Zupa pomidorowa ąęśćłżź")).toBe(
      "zupa pomidorowa aesclzz",
    );
  });

  it("strips English prep words", () => {
    expect(normalise("chopped fresh tomatoes", "en")).toBe("tomatoes");
  });

  it("strips Polish prep words incl. inflected variants", () => {
    expect(normalise("posiekana świeża cebula", "pl")).toBe("cebula");
    expect(normalise("drobno starty ser", "pl")).toBe("ser");
  });

  it("does not strip when the language has no strip list", () => {
    expect(normalise("chopped tomatoes", "xx")).toBe("chopped tomatoes");
  });

  it("strips punctuation and collapses whitespace", () => {
    expect(normalise("  Pomidor,  krojony!  ")).toBe("pomidor krojony");
  });

  it("returns empty string when only prep words remain", () => {
    expect(normalise("chopped fresh", "en")).toBe("");
  });
});
