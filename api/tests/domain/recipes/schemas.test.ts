import { describe, expect, it } from "vitest";

import {
  ingredientLineInputSchema,
  normaliseSection,
  stepInputSchema,
} from "../../../src/domain/recipes/schemas.js";

/**
 * Section-heading contract (2dn.23): normalise on write — trim, collapse
 * inner whitespace, remove terminal colons, "" -> null, max 200 chars. The
 * zod transform runs normalisation BEFORE max(200), so a raw value that
 * collapses under the limit is accepted; a still-too-long heading is
 * rejected.
 */

describe("normaliseSection", () => {
  it("trims and collapses inner whitespace", () => {
    expect(normaliseSection("  Preparation  (sauce)   ")).toBe(
      "Preparation (sauce)",
    );
    expect(normaliseSection("a\tb\n c")).toBe("a b c");
  });

  it("removes terminal colons without changing internal colons", () => {
    expect(normaliseSection(" Sauce: ")).toBe("Sauce");
    expect(normaliseSection("Sauce: :")).toBe("Sauce");
    expect(normaliseSection("Time: 10")).toBe("Time: 10");
    expect(normaliseSection(":")).toBeNull();
  });

  it("maps empty and whitespace-only to null", () => {
    expect(normaliseSection("")).toBeNull();
    expect(normaliseSection("   ")).toBeNull();
    expect(normaliseSection("\t\n")).toBeNull();
  });

  it("maps null/undefined to null", () => {
    expect(normaliseSection(null)).toBeNull();
    expect(normaliseSection(undefined)).toBeNull();
  });

  it("truncates at 200 chars (draft-path cap; the CRUD schema rejects instead)", () => {
    expect(normaliseSection("x".repeat(400))).toBe("x".repeat(200));
    expect(normaliseSection("x".repeat(400))).toHaveLength(200);
  });

  it("is idempotent on already-normalised values", () => {
    expect(normaliseSection("Preparation (sauce)")).toBe("Preparation (sauce)");
  });
});

describe("ingredientLineInputSchema.section", () => {
  it("defaults to undefined when absent (write path maps to NULL)", () => {
    const parsed = ingredientLineInputSchema.parse({
      position: 1,
      rawText: "x",
    });
    expect(parsed.section).toBeUndefined();
    expect(normaliseSection(parsed.section)).toBeNull();
  });

  it("accepts an explicit null", () => {
    const parsed = ingredientLineInputSchema.parse({
      position: 1,
      rawText: "x",
      section: null,
    });
    expect(parsed.section).toBeNull();
  });

  it("normalises a trailing colon in the CRUD schema", () => {
    const parsed = ingredientLineInputSchema.parse({
      position: 1,
      rawText: "x",
      section: "  Sauce:  ",
    });
    expect(parsed.section).toBe("Sauce");
  });

  it("accepts a raw heading that collapses under 200 chars", () => {
    // Raw = 298 chars (double spaces); collapsed = 198 — accepted.
    const raw = `${"a  ".repeat(99)}b`;
    const parsed = ingredientLineInputSchema.parse({
      position: 1,
      rawText: "x",
      section: raw,
    });
    expect(parsed.section).toBe(raw.replace(/ +/g, " "));
    expect(parsed.section).toHaveLength(199);
  });

  it("rejects a heading still over 200 chars after normalisation", () => {
    expect(() =>
      ingredientLineInputSchema.parse({
        position: 1,
        rawText: "x",
        section: "x".repeat(201),
      }),
    ).toThrow();
  });
});

describe("stepInputSchema.section", () => {
  it("normalises the same way (empty -> null)", () => {
    const parsed = stepInputSchema.parse({
      position: 0,
      text: "step",
      section: " ",
    });
    expect(parsed.section).toBeNull();
  });
});
