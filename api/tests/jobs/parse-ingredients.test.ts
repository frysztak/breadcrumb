import { randomUUID } from "node:crypto";

import { asc, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import * as schema from "../../src/db/schema/index.js";
import { useRollback, useTestDb, type Db } from "../harness/db.js";
import { installGraphileWorkerSchema } from "../harness/queue.js";
import { ReplayClient, type FixtureEntry } from "../helpers/ai-fixtures.js";

useRollback();

let db: Db;
let makeUser: (typeof import("../harness/factories.js"))["makeUser"];
let parseIngredients: (typeof import("../../src/jobs/tasks/parse-ingredients.js"))["parseIngredients"];
let parseIngredientLines: (typeof import("../../src/jobs/tasks/parse-ingredients.js"))["parseIngredientLines"];
let validateParsedLine: (typeof import("../../src/jobs/tasks/parse-ingredients.js"))["validateParsedLine"];
let foodAppearsInLine: (typeof import("../../src/jobs/tasks/parse-ingredients.js"))["foodAppearsInLine"];
type ParsedLine =
  import("../../src/jobs/tasks/parse-ingredients.js").ParsedLine;

function line(overrides: Partial<ParsedLine> = {}): ParsedLine {
  return {
    quantityMin: null,
    quantityMax: null,
    unitRaw: null,
    food: "placeholder",
    prepNote: null,
    ...overrides,
  };
}

function chat(lines: ParsedLine[]): FixtureEntry {
  return {
    kind: "chat",
    request: { model: "fixture", messages: [] },
    response: {
      content: JSON.stringify({ lines }),
      model: "fixture-extraction",
      promptTokens: 10,
      completionTokens: 10,
    },
  };
}

async function fixture(language: string | null, rawLines: string[]) {
  const user = await makeUser(db, {
    email: `parse-${randomUUID()}@example.com`,
  });
  const [recipe] = await db
    .insert(schema.recipes)
    .values({ title: "Parse fixture", language, importedByUserId: user.id })
    .returning();
  const [job] = await db
    .insert(schema.importJobs)
    .values({
      createdByUserId: user.id,
      inputKind: "text",
      readerText: "fixture",
      recipeId: recipe.id,
      status: "running",
      step: "parse_ingredients",
      attempts: 1,
      translate: false,
    })
    .returning();
  await db.insert(schema.ingredientLines).values(
    rawLines.map((rawText, position) => ({
      recipeId: recipe.id,
      position,
      rawText,
      matchState: "unmatched" as const,
    })),
  );
  return { job, recipe };
}

const linesOf = (recipeId: string) =>
  db
    .select()
    .from(schema.ingredientLines)
    .where(eq(schema.ingredientLines.recipeId, recipeId))
    .orderBy(asc(schema.ingredientLines.position));

beforeAll(async () => {
  ({ db } = await useTestDb({
    env: { MODEL_EXTRACTION: "fixture-extraction" },
  }));
  await installGraphileWorkerSchema();
  ({ makeUser } = await import("../harness/factories.js"));
  await import("../../src/jobs/tasks/index.js");
  ({
    parseIngredients,
    parseIngredientLines,
    validateParsedLine,
    foodAppearsInLine,
  } = await import("../../src/jobs/tasks/parse-ingredients.js"));
}, 180_000);

describe("imports.parse_ingredients", () => {
  it("persists a mixed batch safely and chains without changing source text", async () => {
    const raw = [
      "2-3 łyżki oliwy",
      "sól do smaku",
      "1 garść natki pietruszki",
      "2 cebule",
    ];
    const { job, recipe } = await fixture("pl", raw);
    await parseIngredients(job.id, {
      provider: new ReplayClient([
        chat([
          line({
            quantityMin: 2,
            quantityMax: 3,
            unitRaw: "łyżki",
            food: "oliwa",
          }),
          line({ food: "sól" }),
          line({ quantityMin: 1, unitRaw: "garść", food: "natka" }),
          line({ quantityMin: 2, unitRaw: "sztuki", food: "marchewka" }),
        ]),
      ]),
    });

    const saved = await linesOf(recipe.id);
    expect(saved.map((item) => item.rawText)).toEqual(raw);
    expect(saved[0]).toMatchObject({
      quantityMin: "2",
      quantityMax: "3",
      quantityRaw: null,
      unit: "pl_lyzka",
      foodText: "oliwa",
    });
    expect(saved[1]).toMatchObject({
      quantityMin: null,
      unit: null,
      foodText: "sól",
    });
    expect(saved[2]).toMatchObject({
      quantityMin: "1",
      quantityRaw: raw[2],
      unit: null,
      foodText: "natka",
    });
    expect(saved[3]).toMatchObject({
      quantityMin: "2",
      unit: "pl_sztuka",
      foodText: null,
    });
    const [advanced] = await db
      .select()
      .from(schema.importJobs)
      .where(eq(schema.importJobs.id, job.id));
    expect(advanced.step).toBe("match_foods");
  });

  it("repairs a line-count mismatch exactly once", async () => {
    const { job, recipe } = await fixture("pl", ["1 jajko", "2 cebule"]);
    await parseIngredients(job.id, {
      provider: new ReplayClient([
        chat([line({ quantityMin: 1, food: "jajko" })]),
        chat([
          line({ quantityMin: 1, unitRaw: "sztuki", food: "jajko" }),
          line({ quantityMin: 2, unitRaw: "sztuki", food: "cebula" }),
        ]),
      ]),
    });
    expect((await linesOf(recipe.id)).map((item) => item.foodText)).toEqual([
      "jajko",
      "cebula",
    ]);
    expect(
      await db
        .select()
        .from(schema.aiUsage)
        .where(eq(schema.aiUsage.jobId, job.id)),
    ).toHaveLength(2);
  });

  it("fails atomically with a stable key when repair still has the wrong count", async () => {
    const { job, recipe } = await fixture("pl", ["1 jajko", "2 cebule"]);
    const provider = new ReplayClient([
      chat([line({ quantityMin: 1, food: "jajko" })]),
      chat([line({ quantityMin: 1, food: "jajko" })]),
    ]);
    await expect(parseIngredients(job.id, { provider })).rejects.toMatchObject({
      userMessage: {
        key: "inbox:error.parseMismatch",
        params: { expected: 2 },
      },
    });
    for (const saved of await linesOf(recipe.id)) {
      expect(saved).toMatchObject({
        quantityMin: null,
        quantityMax: null,
        quantityRaw: null,
        unit: null,
        foodText: null,
      });
    }
  });

  it("reports aggregate parse-quality counters", async () => {
    const { lines, counters } = await parseIngredientLines(
      ["2-3 łyżki oliwy", "1 garść natki", "sól do smaku", "1 pomidor"],
      "pl",
      {
        provider: new ReplayClient([
          chat([
            line({
              quantityMin: 2,
              quantityMax: 3,
              unitRaw: "łyżki",
              food: "oliwa",
            }),
            line({ quantityMin: 1, unitRaw: "garść", food: "natka" }),
            line({ food: "sól" }),
            line({ quantityMin: 1, unitRaw: "sztuka", food: "marchewka" }),
          ]),
        ]),
      },
    );
    expect(lines).toHaveLength(4);
    expect(counters).toEqual({
      total: 4,
      parsed: 3,
      withUnit: 2,
      quantityRawFallback: 1,
      unmatched: 1,
    });
  });
});

describe("deterministic parse safety", () => {
  it("resolves language-specific units and conservative language fallback", () => {
    const cases = [
      ["g", "1 g mąki", "pl", "pl_g"],
      ["kg", "1 kg mąki", "pl", "pl_kg"],
      ["ml", "1 ml mleka", "pl", "pl_ml"],
      ["l", "1 l mleka", "pl", "pl_l"],
      ["dag", "1 dag mąki", "pl", "pl_dag"],
      ["g", "1 g flour", "de", "g"],
    ] as const;
    for (const [unitRaw, rawText, language, expected] of cases) {
      expect(
        validateParsedLine(
          line({
            quantityMin: 1,
            unitRaw,
            food: language === "pl" ? "mąka" : "flour",
          }),
          rawText,
          language,
        ).unit,
        rawText,
      ).toBe(expected);
    }
    expect(
      validateParsedLine(
        line({ quantityMin: 2, unitRaw: "łyżki", food: "cukier" }),
        "2 łyżki cukru",
        "pl",
      ),
    ).toMatchObject({ unit: "pl_lyzka", foodText: "cukier" });
  });

  it("falls back to raw quantity for invalid numbers or unknown units", () => {
    for (const quantities of [
      { quantityMin: -1, quantityMax: null },
      { quantityMin: 0, quantityMax: null },
      { quantityMin: 3, quantityMax: 2 },
      { quantityMin: null, quantityMax: 5 },
      { quantityMin: Number.NaN, quantityMax: null },
    ]) {
      expect(
        validateParsedLine(
          { ...line({ food: "mąka" }), ...quantities },
          "500 g mąki",
          "pl",
        ),
      ).toMatchObject({
        quantityMin: null,
        quantityMax: null,
        quantityRaw: "500 g mąki",
        unit: null,
      });
    }
    expect(
      validateParsedLine(
        line({ quantityMin: 1, unitRaw: "garść", food: "natka" }),
        "1 garść natki",
        "pl",
      ),
    ).toMatchObject({ unit: null, quantityRaw: "1 garść natki" });
  });

  it("distinguishes no unit from a resolved unit and normalises prep notes", () => {
    expect(
      validateParsedLine(
        line({ unitRaw: "", food: "sól" }),
        "sól do smaku",
        "pl",
      ),
    ).toMatchObject({ unit: null, quantityRaw: null, foodText: "sól" });
    expect(
      validateParsedLine(
        line({ unitRaw: "pinch", food: "salt" }),
        "a pinch of salt",
        "en",
      ),
    ).toMatchObject({ unit: "pinch", quantityRaw: null });
    expect(
      validateParsedLine(
        line({
          quantityMin: 1,
          unitRaw: "cup",
          food: "tomatoes",
          prepNote: "  chopped  ",
        }),
        "1 cup tomatoes, chopped",
        "en",
      ).prepNote,
    ).toBe("chopped");
  });

  it("accepts direct and inflected source foods but rejects hallucinations", () => {
    for (const [food, raw] of [
      ["flour", "1½ cup flour"],
      ["cebula", "2 cebule"],
      ["jajko", "2 jajka"],
      ["cukier", "2 łyżki cukru"],
      ["miód", "1 słoik miodu"],
      ["ogórek", "3 ogórki"],
    ]) {
      expect(foodAppearsInLine(food, raw), `${food} in ${raw}`).toBe(true);
    }
    expect(foodAppearsInLine("marchewka", "2 cebule")).toBe(false);
    expect(foodAppearsInLine("", "2 cebule")).toBe(false);
  });
});
