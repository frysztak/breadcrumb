import { describe, expect, it } from "vitest";

import { convert, resolveUnit, toBase } from "../../src/domain/units/index.js";

/**
 * breadcrumb-raz.18 acceptance, pure side: resolveUnit/convert/toBase are the
 * deterministic validation layer the LLM parser is checked against — no DB
 * involved, so these run without any container.
 */
describe("resolveUnit", () => {
  it("resolves Polish inflected forms to the same code as the ASCII form", () => {
    expect(resolveUnit("łyżek", "pl")).toBe("pl_lyzka");
    expect(resolveUnit("lyzka", "pl")).toBe("pl_lyzka");
  });

  it("resolves via code, display_name, then alias map", () => {
    expect(resolveUnit("tbsp", "en")).toBe("tbsp"); // code
    expect(resolveUnit("Tablespoon", "en")).toBe("tbsp"); // display_name, case-insensitive
    expect(resolveUnit("tablespoons", "en")).toBe("tbsp"); // alias
    expect(resolveUnit("łyżeczka", "pl")).toBe("pl_lyzeczka"); // display_name
    expect(resolveUnit("łyżeczek", "pl")).toBe("pl_lyzeczka"); // genitive plural
    expect(resolveUnit("szklankę", "pl")).toBe("pl_szklanka"); // accusative
    expect(resolveUnit("ząbków", "pl")).toBe("pl_zabek"); // genitive plural
  });

  it("resolves Polish metric abbreviations — the dominant written form in recipes (2dn.6 review #2)", () => {
    expect(resolveUnit("g", "pl")).toBe("pl_g");
    expect(resolveUnit("kg", "pl")).toBe("pl_kg");
    expect(resolveUnit("ml", "pl")).toBe("pl_ml");
    expect(resolveUnit("l", "pl")).toBe("pl_l");
    expect(resolveUnit("dag", "pl")).toBe("pl_dag"); // literal alias, unchanged
    // Abbreviations stay scoped: "g" in pl resolves to pl_g, never the EN code.
    expect(resolveUnit("g", "pl")).not.toBe("g");
  });

  it("normalizes whitespace and trailing periods", () => {
    expect(resolveUnit("  tbsp. ", "en")).toBe("tbsp");
    expect(resolveUnit("2 tbsp", "en")).toBeNull(); // quantity is not part of the unit
  });

  it("is scoped to the requested language", () => {
    expect(resolveUnit("łyżka", "en")).toBeNull();
    expect(resolveUnit("tablespoon", "pl")).toBeNull();
  });

  it("returns null for unknown units and empty input, never throws", () => {
    expect(resolveUnit("smidgen", "en")).toBeNull();
    expect(resolveUnit("", "en")).toBeNull();
    expect(resolveUnit("   ", "pl")).toBeNull();
  });
});

describe("convert", () => {
  it("converts within the same kind", () => {
    expect(convert(2, "tbsp", "ml")).toBe(30);
    expect(convert(0.5, "kg", "g")).toBe(500);
    expect(convert(1, "cup", "ml")).toBe(240);
    expect(convert(2, "pl_lyzka", "pl_ml")).toBe(30); // cross-language, same kind
    expect(convert(3, "pl_lyzka", "tbsp")).toBe(3); // identical bases, different codes
  });

  it("throws on cross-kind conversion, naming Phase 3 food_measures", () => {
    expect(() => convert(1, "cup", "g")).toThrow(/Phase 3.*food_measures/);
    expect(() => convert(1, "piece", "tbsp")).toThrow(/Phase 3.*food_measures/);
  });

  it("throws on unknown codes", () => {
    expect(() => convert(1, "smidgen", "g")).toThrow(
      /Unknown unit code: smidgen/,
    );
    expect(() => convert(1, "g", "smidgen")).toThrow(
      /Unknown unit code: smidgen/,
    );
  });
});

describe("toBase", () => {
  it("converts a quantity to the kind's base unit", () => {
    expect(toBase(3, "tbsp")).toBe(45);
    expect(toBase(2, "kg")).toBe(2000);
    expect(toBase(4, "pl_sztuka")).toBe(4);
  });

  it("throws on unknown codes", () => {
    expect(() => toBase(1, "smidgen")).toThrow(/Unknown unit code/);
  });
});
