import { describe, expect, it } from "vitest";

import { normalise } from "../../../src/domain/foods/normalise.js";

describe("food-name normalization", () => {
  it("folds text and strips only language-specific preparation words", () => {
    const cases = [
      ["Pomidor", undefined, "pomidor"],
      ["Zupa pomidorowa ąęśćłżź", undefined, "zupa pomidorowa aesclzz"],
      ["chopped fresh tomatoes", "en", "tomatoes"],
      ["posiekana świeża cebula", "pl", "cebula"],
      ["drobno starty ser", "pl", "ser"],
      ["chopped tomatoes", "xx", "chopped tomatoes"],
      ["  Pomidor,  krojony!  ", undefined, "pomidor krojony"],
      ["chopped fresh", "en", ""],
    ] as const;
    for (const [input, language, expected] of cases) {
      expect(normalise(input, language), `${language ?? "none"}:${input}`).toBe(
        expected,
      );
    }
  });
});
