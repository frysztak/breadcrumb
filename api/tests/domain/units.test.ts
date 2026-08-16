import { describe, expect, it } from "vitest";

import { convert, resolveUnit, toBase } from "../../src/domain/units/index.js";

describe("unit contracts", () => {
  it("resolves normalized aliases only within the requested language", () => {
    const cases = [
      ["łyżek", "pl", "pl_lyzka"],
      ["lyzka", "pl", "pl_lyzka"],
      ["tbsp", "en", "tbsp"],
      ["Tablespoon", "en", "tbsp"],
      ["tablespoons", "en", "tbsp"],
      ["łyżeczek", "pl", "pl_lyzeczka"],
      ["szklankę", "pl", "pl_szklanka"],
      ["ząbków", "pl", "pl_zabek"],
      ["g", "pl", "pl_g"],
      ["kg", "pl", "pl_kg"],
      ["ml", "pl", "pl_ml"],
      ["l", "pl", "pl_l"],
      ["dag", "pl", "pl_dag"],
      ["  tbsp. ", "en", "tbsp"],
      ["2 tbsp", "en", null],
      ["łyżka", "en", null],
      ["tablespoon", "pl", null],
      ["smidgen", "en", null],
      ["", "en", null],
    ] as const;
    for (const [input, language, expected] of cases) {
      expect(resolveUnit(input, language), `${language}:${input}`).toBe(
        expected,
      );
    }
  });

  it("converts compatible units and rejects cross-kind or unknown codes", () => {
    for (const [quantity, from, to, expected] of [
      [2, "tbsp", "ml", 30],
      [0.5, "kg", "g", 500],
      [1, "cup", "ml", 240],
      [2, "pl_lyzka", "pl_ml", 30],
      [3, "pl_lyzka", "tbsp", 3],
    ] as const) {
      expect(convert(quantity, from, to)).toBe(expected);
    }
    expect(() => convert(1, "cup", "g")).toThrow(/Phase 3.*food_measures/);
    expect(() => convert(1, "smidgen", "g")).toThrow(/Unknown unit code/);
    expect(() => convert(1, "g", "smidgen")).toThrow(/Unknown unit code/);
  });

  it("converts to base units and rejects unknown codes", () => {
    expect(toBase(3, "tbsp")).toBe(45);
    expect(toBase(2, "kg")).toBe(2000);
    expect(toBase(4, "pl_sztuka")).toBe(4);
    expect(() => toBase(1, "smidgen")).toThrow(/Unknown unit code/);
  });
});
