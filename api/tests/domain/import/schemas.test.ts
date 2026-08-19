import { z } from "zod";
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
    ingredients: [{ rawText: "500 g kapusty", section: null }],
    steps: [{ text: "Duś.", section: null }],
  });

describe("RecipeDraft", () => {
  it("is the schema-constrained minimal structure response", () => {
    expect(valid()).toMatchObject({
      title: "  Bigos  ",
      language: "pl",
      ingredients: [{ rawText: "500 g kapusty" }],
    });
  });

  it("preserves free-form serving wording", () => {
    expect(
      recipeDraftSchema.parse({
        ...valid(),
        servings: "8 - 10 kotletów",
      }).servings,
    ).toBe("8 - 10 kotletów");
    expect(recipeDraftSchema.parse({ ...valid(), servings: 4 }).servings).toBe(
      4,
    );
  });

  it("validates real ISO 639-1 language codes rather than just two letters", () => {
    expect(normaliseIso6391Language("pl")).toBe("pl");
    expect(normaliseIso6391Language("EN")).toBe("en");
    expect(normaliseIso6391Language("zz")).toBeNull();
    expect(normaliseIso6391Language("pl-PL")).toBeNull();
  });

  it("requires nullable section fields for every draft line", () => {
    const parsed = recipeDraftSchema.safeParse({
      ...valid(),
      ingredients: [{ rawText: "500 g kapusty" }],
      steps: [{ text: "Duś." }],
    });
    expect(parsed.success).toBe(false);
  });

  it("emits required section properties for OpenAI strict JSON Schema", () => {
    const jsonSchema = z.toJSONSchema(recipeDraftSchema, {
      target: "openAI",
    }) as unknown as {
      properties: {
        ingredients: { items: { required: string[] } };
        steps: { items: { required: string[] } };
      };
    };

    expect(jsonSchema.properties.ingredients.items.required).toContain(
      "section",
    );
    expect(jsonSchema.properties.steps.items.required).toContain("section");
  });

  it("normalises section headings while preserving line text and order", () => {
    const sane = sanitiseRecipeDraft({
      ...valid(),
      ingredients: [
        { rawText: "500 g mąki", section: "  Ciasto:\n  " },
        { rawText: "2 jajka", section: "" },
        { rawText: "szczypta soli", section: null },
      ],
      steps: [
        { text: "Zagnieć.", section: "  Ciasto:  " },
        { text: "Odstaw.", section: "x".repeat(201) },
      ],
    });

    expect(sane).toMatchObject({
      ingredients: [
        { rawText: "500 g mąki", section: "Ciasto" },
        { rawText: "2 jajka", section: null },
        { rawText: "szczypta soli", section: null },
      ],
      steps: [
        { text: "Zagnieć.", section: "Ciasto" },
        { text: "Odstaw.", section: "x".repeat(200) },
      ],
    });
  });

  it("rejects non-recipe sanity failures after schema parsing", () => {
    expect(sanitiseRecipeDraft({ ...valid(), title: "  " })).toBeNull();
    expect(sanitiseRecipeDraft({ ...valid(), language: "zz" })).toBeNull();
    expect(sanitiseRecipeDraft({ ...valid(), ingredients: [] })).toBeNull();
    expect(sanitiseRecipeDraft({ ...valid(), steps: [] })).toBeNull();
  });
});
