import { describe, expect, it } from "vitest";

import {
  normalise,
  normaliseCanonicalKey,
  preservesFoodModifiers,
} from "../../../src/domain/foods/normalise.js";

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

  it("keeps identity-changing modifiers in canonical keys", () => {
    expect(normaliseCanonicalKey("Papryka wędzona")).toBe("papryka wedzona");
    expect(normaliseCanonicalKey("chopped tomatoes", "en")).toBe("tomatoes");
    expect(normaliseCanonicalKey("Papryki ostrej")).toBe("papryki ostrej");
    expect(normaliseCanonicalKey("Papryki słodkiej")).toBe("papryki slodkiej");
    expect(preservesFoodModifiers("papryka wędzona", "papryka", "pl")).toBe(
      false,
    );
    expect(
      preservesFoodModifiers("papryka wędzona", "papryka wędzona", "pl"),
    ).toBe(true);
    expect(preservesFoodModifiers("twarożek", "twaróg", "pl")).toBe(true);
  });
});
