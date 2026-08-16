import { beforeAll, describe, expect, it } from "vitest";
import { asc, eq } from "drizzle-orm";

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

/** The provider must receive an OBJECT-root schema response (2dn.6 review
 * #1): every fixture body is `{ lines: [...] }`, never a bare array. */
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

/** One LLM-shaped line (the model's half of the contract). */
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

/** Insert a job + recipe + ingredient lines, all in one transaction. */
async function fixture(opts: {
  language: string | null;
  rawLines: string[];
  jobOverrides?: Partial<typeof schema.importJobs.$inferInsert>;
}) {
  const user = await makeUser(db, {
    email: `parse-${crypto.randomUUID()}@example.com`,
  });
  const [recipe] = await db
    .insert(schema.recipes)
    .values({
      title: "Parse fixture",
      language: opts.language,
      importedByUserId: user.id,
    })
    .returning({ id: schema.recipes.id });
  const [job] = await db
    .insert(schema.importJobs)
    .values({
      createdByUserId: user.id,
      inputKind: "text",
      readerText: "fixture",
      recipeId: recipe!.id,
      status: "running",
      step: "parse_ingredients",
      attempts: 1,
      translate: false,
      ...opts.jobOverrides,
    })
    .returning();
  await db.insert(schema.ingredientLines).values(
    opts.rawLines.map((rawText, position) => ({
      recipeId: recipe!.id,
      position,
      rawText,
      quantityMin: null,
      quantityMax: null,
      quantityRaw: null,
      unit: null,
      foodText: null,
      foodId: null,
      prepNote: null,
      matchState: "unmatched" as const,
    })),
  );
  return { user, recipe: recipe!, job: job! };
}

async function linesOf(recipeId: string) {
  return db
    .select()
    .from(schema.ingredientLines)
    .where(eq(schema.ingredientLines.recipeId, recipeId))
    .orderBy(asc(schema.ingredientLines.position));
}

beforeAll(async () => {
  ({ db } = await useTestDb({
    env: { MODEL_EXTRACTION: "fixture-extraction" },
  }));
  // chain() enqueues imports.match_foods via graphile_worker.add_job inside
  // the step's transaction — the shared harness container needs the queue
  // schema installed (same as structure.test.ts).
  await installGraphileWorkerSchema();
  ({ makeUser } = await import("../harness/factories.js"));
  // chain() enqueues imports.match_foods by name — register the real task
  // registry so the enqueue finds it (2dn.20 made match_foods a real task
  // instead of an imports.ts foundation stub).
  await import("../../src/jobs/tasks/index.js");
  ({
    parseIngredients,
    parseIngredientLines,
    validateParsedLine,
    foodAppearsInLine,
  } = await import("../../src/jobs/tasks/parse-ingredients.js"));
}, 180_000);

describe("imports.parse_ingredients (acceptance)", () => {
  it('"2-3 łyżki oliwy" -> min 2, max 3, unit pl_lyzka, food "oliwa"', async () => {
    const { job, recipe } = await fixture({
      language: "pl",
      rawLines: ["2-3 łyżki oliwy"],
    });
    const replay = new ReplayClient([
      chat([
        line({
          quantityMin: 2,
          quantityMax: 3,
          unitRaw: "łyżki",
          food: "oliwa",
        }),
      ]),
    ]);

    await parseIngredients(job.id, { provider: replay });

    const [saved] = await linesOf(recipe.id);
    expect(saved).toMatchObject({
      quantityMin: "2",
      quantityMax: "3",
      quantityRaw: null,
      unit: "pl_lyzka",
      foodText: "oliwa",
      prepNote: null,
      rawText: "2-3 łyżki oliwy",
    });
    const [savedJob] = await db
      .select()
      .from(schema.importJobs)
      .where(eq(schema.importJobs.id, job.id));
    expect(savedJob!.step).toBe("match_foods");
  });

  it('"1½ cup flour" -> min 1.5, unit cup, food "flour"', async () => {
    const { job, recipe } = await fixture({
      language: "en",
      rawLines: ["1½ cup flour"],
    });
    const replay = new ReplayClient([
      chat([line({ quantityMin: 1.5, unitRaw: "cup", food: "flour" })]),
    ]);

    await parseIngredients(job.id, { provider: replay });

    const [saved] = await linesOf(recipe.id);
    expect(saved).toMatchObject({
      quantityMin: "1.5",
      quantityMax: null,
      quantityRaw: null,
      unit: "cup",
      foodText: "flour",
    });
  });

  it('"sól do smaku" persists with NULL quantities and unit, never dropped', async () => {
    const { job, recipe } = await fixture({
      language: "pl",
      rawLines: ["sól do smaku"],
    });
    const replay = new ReplayClient([chat([line({ food: "sól" })])]);

    await parseIngredients(job.id, { provider: replay });

    const [saved] = await linesOf(recipe.id);
    expect(saved).toMatchObject({
      quantityMin: null,
      quantityMax: null,
      quantityRaw: null,
      unit: null,
      foodText: "sól",
      rawText: "sól do smaku",
    });
  });

  it('"1 opakowanie makaronu (500 g)" resolves to a known unit, never an invented one', async () => {
    const { job, recipe } = await fixture({
      language: "pl",
      rawLines: ["1 opakowanie makaronu (500 g)"],
    });
    const replay = new ReplayClient([
      chat([
        line({
          quantityMin: 1,
          unitRaw: "opakowanie",
          food: "makaron",
          prepNote: null,
        }),
      ]),
    ]);

    await parseIngredients(job.id, { provider: replay });

    const [saved] = await linesOf(recipe.id);
    expect(saved).toMatchObject({
      quantityMin: "1",
      unit: "pl_opakowanie",
      foodText: "makaron",
    });
    expect(saved!.quantityRaw).toBeNull();
  });

  it('Polish metric abbreviations resolve: "500 g mąki" -> unit pl_g (2dn.6 review #2)', async () => {
    const { job, recipe } = await fixture({
      language: "pl",
      rawLines: ["500 g mąki"],
    });
    const replay = new ReplayClient([
      chat([line({ quantityMin: 500, unitRaw: "g", food: "mąka" })]),
    ]);

    await parseIngredients(job.id, { provider: replay });

    const [saved] = await linesOf(recipe.id);
    expect(saved).toMatchObject({
      quantityMin: "500",
      quantityRaw: null,
      unit: "pl_g",
      foodText: "mąka",
    });
  });

  it("an unknown unit falls back to quantity_raw with a NULL unit — the FK is never violated", async () => {
    const { job, recipe } = await fixture({
      language: "pl",
      rawLines: ["1 garść natki pietruszki"],
    });
    const replay = new ReplayClient([
      chat([line({ quantityMin: 1, unitRaw: "garść", food: "natka" })]),
    ]);

    await parseIngredients(job.id, { provider: replay });

    const [saved] = await linesOf(recipe.id);
    expect(saved).toMatchObject({
      quantityMin: "1",
      quantityMax: null,
      unit: null,
      foodText: "natka",
      quantityRaw: "1 garść natki pietruszki",
    });
  });

  it("input line count === output line count, rawText never overwritten, all lines persisted", async () => {
    const rawLines = ["500 g mąki", "2 jajka", "sól do smaku"];
    const { job, recipe } = await fixture({ language: "pl", rawLines });
    const replay = new ReplayClient([
      chat([
        line({ quantityMin: 500, unitRaw: "g", food: "mąka" }),
        line({ quantityMin: 2, unitRaw: "sztuki", food: "jajko" }),
        line({ food: "sól" }),
      ]),
    ]);

    await parseIngredients(job.id, { provider: replay });

    const saved = await linesOf(recipe.id);
    expect(saved).toHaveLength(3);
    expect(saved.map((item) => item.rawText)).toEqual(rawLines);
    expect(saved.map((item) => item.foodText)).toEqual([
      "mąka",
      "jajko",
      "sól",
    ]);
  });

  it("a count slip engages the repair retry, which fixes it (2dn.6 review #4)", async () => {
    const { job, recipe } = await fixture({
      language: "pl",
      rawLines: ["1 jajko", "2 cebule"],
    });
    const replay = new ReplayClient([
      // First attempt: the model merged the two lines into one.
      chat([line({ quantityMin: 1, food: "jajko" })]),
      // Repair retry: callStructured feeds the validation error back.
      chat([
        line({ quantityMin: 1, unitRaw: "sztuki", food: "jajko" }),
        line({ quantityMin: 2, unitRaw: "sztuki", food: "cebula" }),
      ]),
    ]);

    await parseIngredients(job.id, { provider: replay });

    const saved = await linesOf(recipe.id);
    expect(saved.map((item) => item.foodText)).toEqual(["jajko", "cebula"]);
    const usage = await db
      .select()
      .from(schema.aiUsage)
      .where(eq(schema.aiUsage.jobId, job.id));
    expect(usage).toHaveLength(2);
  });

  it("a persistent count slip fails with the parseMismatch key, not the generic error (2dn.6 review #7)", async () => {
    const { job, recipe } = await fixture({
      language: "pl",
      rawLines: ["1 jajko", "2 cebule"],
    });
    const replay = new ReplayClient([
      chat([line({ quantityMin: 1, food: "jajko" })]),
      chat([line({ quantityMin: 1, food: "jajko" })]), // still wrong after repair
    ]);

    const error = await parseIngredients(job.id, {
      provider: replay,
    }).catch((err: unknown) => err);
    expect(error).toMatchObject({
      userMessage: {
        key: "inbox:error.parseMismatch",
        params: { expected: 2 },
      },
    });
    const saved = await linesOf(recipe.id);
    for (const item of saved) {
      expect(item).toMatchObject({
        quantityMin: null,
        quantityMax: null,
        quantityRaw: null,
        unit: null,
        foodText: null,
        prepNote: null,
      });
    }
  });

  it("a hallucinated food never reaches food_text; the validated quantity/unit survive (2dn.6 review #3)", async () => {
    const { job, recipe } = await fixture({
      language: "pl",
      rawLines: ["2 cebule"],
    });
    const replay = new ReplayClient([
      chat([line({ quantityMin: 2, unitRaw: "sztuki", food: "marchewka" })]),
    ]);

    await parseIngredients(job.id, { provider: replay });

    const [saved] = await linesOf(recipe.id);
    expect(saved).toMatchObject({
      quantityMin: "2",
      quantityMax: null,
      quantityRaw: null,
      unit: "pl_sztuka",
      foodText: null,
      prepNote: null,
      rawText: "2 cebule",
    });
  });

  it("records eval counters (parsed / withUnit / quantityRawFallback / unmatched)", async () => {
    const { lines, counters } = await parseIngredientLines(
      [
        "2-3 łyżki oliwy",
        "1 garść natki",
        "sól do smaku",
        "1 pomidor, pokrojony",
      ],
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
            // hallucination: food rejected, but the unit still resolves
            line({ quantityMin: 1, unitRaw: "sztuka", food: "marchewka" }),
          ]),
        ]),
      },
    );
    expect(counters).toEqual({
      total: 4,
      parsed: 3,
      withUnit: 2, // pl_lyzka + pl_sztuka (garść is unknown)
      quantityRawFallback: 1, // the garść line
      unmatched: 1, // marchewka
    });
    expect(lines).toHaveLength(4);
  });
});

describe("validateParsedLine (deterministic safety net)", () => {
  it("resolves inflected Polish units and Polish nominative foods", () => {
    const result = validateParsedLine(
      {
        quantityMin: 2,
        quantityMax: 3,
        unitRaw: "łyżki",
        food: "oliwa",
        prepNote: null,
      },
      "2-3 łyżki oliwy",
      "pl",
    );
    expect(result).toEqual({
      quantityMin: 2,
      quantityMax: 3,
      quantityRaw: null,
      unit: "pl_lyzka",
      foodText: "oliwa",
      prepNote: null,
    });
  });

  it("resolves Polish metric abbreviations (2dn.6 review #2)", () => {
    for (const [unitRaw, code] of [
      ["g", "pl_g"],
      ["kg", "pl_kg"],
      ["ml", "pl_ml"],
      ["l", "pl_l"],
      ["dag", "pl_dag"],
    ] as const) {
      const result = validateParsedLine(
        {
          quantityMin: 1,
          quantityMax: null,
          unitRaw,
          food: "mąka",
          prepNote: null,
        },
        `1 ${unitRaw} mąki`,
        "pl",
      );
      expect(result).toMatchObject({ unit: code, quantityRaw: null });
    }
  });

  it("falls back to the EN unit set for NULL and unseeded languages (2dn.6 review #5)", () => {
    for (const language of [null, "de", "fr"]) {
      const result = validateParsedLine(
        {
          quantityMin: 500,
          quantityMax: null,
          unitRaw: "g",
          food: "flour",
          prepNote: null,
        },
        "500 g flour",
        language,
      );
      expect(result).toMatchObject({ unit: "g", quantityRaw: null });
    }
    // A language-specific unit still does NOT leak across the fallback.
    const pl = validateParsedLine(
      {
        quantityMin: 1,
        quantityMax: null,
        unitRaw: "łyżka",
        food: "sól",
        prepNote: null,
      },
      "1 łyżka soli",
      null,
    );
    expect(pl.unit).toBeNull();
    expect(pl.quantityRaw).toBe("1 łyżka soli");
  });

  it("stem-changing Polish inflections pass the loose check and keep the line (2dn.6 review #3)", () => {
    const result = validateParsedLine(
      {
        quantityMin: 2,
        quantityMax: null,
        unitRaw: "łyżki",
        food: "cukier",
        prepNote: null,
      },
      "2 łyżki cukru",
      "pl",
    );
    expect(result).toMatchObject({
      quantityMin: 2,
      unit: "pl_lyzka",
      foodText: "cukier",
    });
  });

  it("falls back to quantity_raw when quantities are not finite positive numbers", () => {
    for (const bad of [
      { quantityMin: -1, quantityMax: null },
      { quantityMin: 0, quantityMax: null },
      { quantityMin: 3, quantityMax: 2 }, // min > max
      { quantityMin: null, quantityMax: 5 }, // max without min
      { quantityMin: Number.NaN, quantityMax: null },
    ]) {
      const result = validateParsedLine(
        { ...line({ food: "mąka" }), ...bad },
        "500 g mąki",
        "pl",
      );
      expect(result).toMatchObject({
        quantityMin: null,
        quantityMax: null,
        quantityRaw: "500 g mąki",
        unit: null,
        foodText: "mąka",
      });
    }
  });

  it("keeps a resolved unit even when both quantities are null (a pinch)", () => {
    const result = validateParsedLine(
      {
        quantityMin: null,
        quantityMax: null,
        unitRaw: "pinch",
        food: "salt",
        prepNote: null,
      },
      "a pinch of salt",
      "en",
    );
    expect(result).toMatchObject({
      quantityMin: null,
      quantityMax: null,
      quantityRaw: null,
      unit: "pinch",
      foodText: "salt",
    });
  });

  it("a null/empty unitRaw is 'no unit', not an unknown unit — no fallback", () => {
    const result = validateParsedLine(
      {
        quantityMin: null,
        quantityMax: null,
        unitRaw: "",
        food: "sól",
        prepNote: null,
      },
      "sól do smaku",
      "pl",
    );
    expect(result).toMatchObject({
      quantityRaw: null,
      unit: null,
      foodText: "sól",
    });
  });

  it("trims prepNote and treats empty as null", () => {
    const result = validateParsedLine(
      {
        quantityMin: 1,
        quantityMax: null,
        unitRaw: "cup",
        food: "tomatoes",
        prepNote: "  finely chopped  ",
      },
      "1 cup tomatoes, finely chopped",
      "en",
    );
    expect(result).toMatchObject({ prepNote: "finely chopped" });
  });
});

describe("foodAppearsInLine (loose substring check)", () => {
  it("matches direct, accent-folded, and inflected forms", () => {
    expect(foodAppearsInLine("flour", "1½ cup flour")).toBe(true);
    expect(foodAppearsInLine("oliwa", "2-3 łyżki oliwy")).toBe(true); // genitive, folded
    expect(foodAppearsInLine("sól", "sól do smaku")).toBe(true);
    expect(foodAppearsInLine("CEBULA", "2 cebule")).toBe(true); // case + inflection
    expect(foodAppearsInLine("jajko", "2 jajka")).toBe(true); // plural
    expect(foodAppearsInLine("makaron", "1 opakowanie makaronu (500 g)")).toBe(
      true,
    );
  });

  it("tolerates stem-changing Polish inflections (2dn.6 review #3)", () => {
    expect(foodAppearsInLine("cukier", "2 łyżki cukru")).toBe(true); // -ie- stem drops
    expect(foodAppearsInLine("miód", "1 słoik miodu")).toBe(true); // ó -> o
    expect(foodAppearsInLine("ogórek", "3 ogórki")).toBe(true);
    expect(foodAppearsInLine("pieprz", "szczypta pieprzu")).toBe(true);
  });

  it("rejects foods absent from the source", () => {
    expect(foodAppearsInLine("marchewka", "2 cebule")).toBe(false);
    expect(foodAppearsInLine("", "2 cebule")).toBe(false);
    expect(foodAppearsInLine("   ", "2 cebule")).toBe(false);
  });
});
