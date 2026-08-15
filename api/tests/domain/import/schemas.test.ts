import { describe, expect, it } from "vitest";

import {
  normaliseIso6391Language,
  recipeDraftSchema,
  sanitiseRecipeDraft,
} from "../../../src/domain/import/schemas.js";

const valid = () =>
  recipeDraftSchema.parse({
    title: "  Bigos  ",
    language: "pl",
    servings: null,
    notes: null,
    ingredients: [{ rawText: "500 g kapusty" }],
    steps: [{ text: "Duś." }],
  });

describe("RecipeDraft", () => {
  it("is the schema-constrained minimal structure response", () => {
    expect(valid()).toMatchObject({
      title: "  Bigos  ",
      language: "pl",
      ingredients: [{ rawText: "500 g kapusty" }],
    });
  });

  it("validates real ISO 639-1 language codes rather than just two letters", () => {
    expect(normaliseIso6391Language("pl")).toBe("pl");
    expect(normaliseIso6391Language("EN")).toBe("en");
    expect(normaliseIso6391Language("zz")).toBeNull();
    expect(normaliseIso6391Language("pl-PL")).toBeNull();
  });

  it("rejects non-recipe sanity failures after schema parsing", () => {
    expect(sanitiseRecipeDraft({ ...valid(), title: "  " })).toBeNull();
    expect(sanitiseRecipeDraft({ ...valid(), language: "zz" })).toBeNull();
    expect(sanitiseRecipeDraft({ ...valid(), ingredients: [] })).toBeNull();
    expect(sanitiseRecipeDraft({ ...valid(), steps: [] })).toBeNull();
  });
});
