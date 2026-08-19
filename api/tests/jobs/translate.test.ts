import { randomUUID } from "node:crypto";

import { asc, eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import * as schema from "../../src/db/schema/index.js";
import { useRollback, useTestDb, type Db } from "../harness/db.js";
import { installGraphileWorkerSchema } from "../harness/queue.js";
import {
  RecordingClient,
  ReplayClient,
  type FixtureEntry,
} from "../helpers/ai-fixtures.js";

useRollback();

let db: Db;
let makeUser: (typeof import("../harness/factories.js"))["makeUser"];
let translateImport: (typeof import("../../src/jobs/tasks/translate.js"))["translateImport"];
let numericTokens: (typeof import("../../src/jobs/tasks/translate.js"))["numericTokens"];

function chat(content: string): FixtureEntry {
  return {
    kind: "chat",
    request: { model: "fixture", messages: [] },
    response: {
      content,
      model: "fixture-extraction",
      promptTokens: 10,
      completionTokens: 10,
    },
  };
}

/** The well-formed Polish translation fixture for the default recipe. */
function translatedFixture(
  overrides: {
    title?: string;
    notes?: string | null;
    ingredients?: Array<{ index: number; rawText: string }>;
    steps?: Array<{ index: number; text: string }>;
    sections?: Array<{ index: number; text: string }>;
  } = {},
) {
  return JSON.stringify({
    title: "Bigos",
    notes: "Zimowy klasyk.",
    ingredients: [
      { index: 1, rawText: "500 g kapusty" },
      { index: 2, rawText: "300 g kiełbasy" },
    ],
    steps: [
      { index: 1, text: "Poszatkuj kapustę." },
      { index: 2, text: "Duś powoli." },
    ],
    ...overrides,
  });
}

/** An English recipe ready for translation, plus its import job at the
 * translate step. */
async function fixture(
  overrides: {
    translate?: boolean;
    language?: string | null;
  } = {},
) {
  const user = await makeUser(db, {
    email: `translate-${randomUUID()}@example.com`,
  });
  const [recipe] = await db
    .insert(schema.recipes)
    .values({
      title: "Hunter's stew",
      language: overrides.language === undefined ? "en" : overrides.language,
      notes: "A winter classic.",
      state: "draft",
      importedByUserId: user.id,
    })
    .returning();
  const [job] = await db
    .insert(schema.importJobs)
    .values({
      createdByUserId: user.id,
      inputKind: "text",
      readerText: "hunter's stew",
      recipeId: recipe.id,
      status: "running",
      step: "translate",
      attempts: 1,
      translate: overrides.translate ?? true,
    })
    .returning();
  const [src] = await db
    .insert(schema.sources)
    .values({
      kind: "web",
      importJobId: job.id,
      recipeId: recipe.id,
      readerText: "Hunter's stew\n500 g cabbage",
    })
    .returning();
  return { user, recipe: recipe!, job: job!, source: src! };
}

async function recipeWithContent() {
  return recipeWithSections([null, null], [null, null]);
}

async function recipeWithSections(
  ingredientSections: Array<string | null>,
  stepSections: Array<string | null>,
) {
  const base = await fixture();
  await db.insert(schema.ingredientLines).values(
    ingredientSections.map((section, position) => ({
      recipeId: base.recipe.id,
      position,
      rawText: position === 0 ? "500 g cabbage" : "300 g sausage",
      matchState: "unmatched" as const,
      section,
    })),
  );
  await db.insert(schema.steps).values(
    stepSections.map((section, position) => ({
      recipeId: base.recipe.id,
      position,
      text: position === 0 ? "Shred the cabbage." : "Simmer slowly.",
      section,
    })),
  );
  return base;
}

async function readTranslated(recipeId: string) {
  const [recipe] = await db
    .select({
      title: schema.recipes.title,
      language: schema.recipes.language,
      notes: schema.recipes.notes,
    })
    .from(schema.recipes)
    .where(eq(schema.recipes.id, recipeId));
  const [lines, stepRows] = await Promise.all([
    db
      .select({
        rawText: schema.ingredientLines.rawText,
        section: schema.ingredientLines.section,
      })
      .from(schema.ingredientLines)
      .where(eq(schema.ingredientLines.recipeId, recipeId))
      .orderBy(asc(schema.ingredientLines.position)),
    db
      .select({
        text: schema.steps.text,
        section: schema.steps.section,
      })
      .from(schema.steps)
      .where(eq(schema.steps.recipeId, recipeId))
      .orderBy(asc(schema.steps.position)),
  ]);
  return { recipe, lines, stepRows };
}

async function usage(jobId: string) {
  const rows = await db
    .select({ task: schema.aiUsage.task })
    .from(schema.aiUsage)
    .where(eq(schema.aiUsage.jobId, jobId));
  return rows.map((row) => row.task);
}

beforeAll(async () => {
  ({ db } = await useTestDb({
    env: { PRIMARY_LANGUAGE: "pl", MODEL_EXTRACTION: "fixture-extraction" },
  }));
  await installGraphileWorkerSchema();
  ({ makeUser } = await import("../harness/factories.js"));
  ({ translateImport, numericTokens } =
    await import("../../src/jobs/tasks/translate.js"));
  // translate chains to imports.parse_ingredients inside its transaction;
  // the registry must know the task name for the enqueue.
  await import("../../src/jobs/tasks/parse-ingredients.js");
}, 180_000);

describe("imports.translate", () => {
  it("translates title, notes, steps and ingredient lines into the primary language, sets recipes.language, and keeps counts identical", async () => {
    const base = await recipeWithContent();
    const recording = new RecordingClient(
      new ReplayClient([chat(translatedFixture())]),
    );

    await translateImport(base.job.id, { provider: recording });

    const { recipe, lines, stepRows } = await readTranslated(base.recipe.id);
    expect(recipe).toMatchObject({
      title: "Bigos",
      language: "pl",
      notes: "Zimowy klasyk.",
    });
    expect(lines.map((line) => line.rawText)).toEqual([
      "500 g kapusty",
      "300 g kiełbasy",
    ]);
    expect(stepRows.map((step) => step.text)).toEqual([
      "Poszatkuj kapustę.",
      "Duś powoli.",
    ]);

    const [job] = await db
      .select()
      .from(schema.importJobs)
      .where(eq(schema.importJobs.id, base.job.id));
    expect(job).toMatchObject({ step: "parse_ingredients" });

    // One wire call, attributed to the translate task.
    expect(recording.entries).toHaveLength(1);
    expect(await usage(base.job.id)).toEqual(["translate"]);

    // The source keeps the untranslated original.
    const [source] = await db
      .select({ readerText: schema.sources.readerText })
      .from(schema.sources)
      .where(eq(schema.sources.id, base.source.id));
    expect(source!.readerText).toBe("Hunter's stew\n500 g cabbage");
  });

  it("numbers every input line so the batch contract is explicit in the call", async () => {
    const base = await recipeWithContent();
    const recording = new RecordingClient(
      new ReplayClient([chat(translatedFixture())]),
    );

    await translateImport(base.job.id, { provider: recording });

    const first = recording.entries[0];
    expect(first?.kind).toBe("chat");
    if (first?.kind !== "chat") throw new Error("expected a chat request");
    const userMessage = first.request.messages[1]?.content;
    expect(userMessage).toEqual(expect.any(String));
    expect(userMessage).toContain("Target language (ISO 639-1): pl");
    expect(userMessage).toContain("Title: Hunter's stew");
    expect(userMessage).toContain("1. 500 g cabbage");
    expect(userMessage).toContain("2. 300 g sausage");
    expect(userMessage).toContain("1. Shred the cabbage.");
    expect(userMessage).toContain("2. Simmer slowly.");
    expect(userMessage).not.toContain("Section headings");
  });

  it("translates each distinct ingredient and step heading once and maps it to every row", async () => {
    const base = await recipeWithSections(
      ["Sauce", "Garnish"],
      ["Prep", "Finish"],
    );
    const recording = new RecordingClient(
      new ReplayClient([
        chat(
          translatedFixture({
            sections: [
              { index: 1, text: "Sos:" },
              { index: 2, text: "Dekoracja" },
              { index: 3, text: "Przygotowanie" },
              { index: 4, text: "Finisz" },
            ],
          }),
        ),
      ]),
    );

    await translateImport(base.job.id, { provider: recording });

    const { lines, stepRows } = await readTranslated(base.recipe.id);
    expect(lines.map((line) => line.section)).toEqual(["Sos", "Dekoracja"]);
    expect(stepRows.map((step) => step.section)).toEqual([
      "Przygotowanie",
      "Finisz",
    ]);
    const first = recording.entries[0];
    if (first?.kind !== "chat") throw new Error("expected a chat request");
    const userMessage = first.request.messages[1]?.content;
    expect(userMessage).toEqual(expect.any(String));
    expect(userMessage).toContain("return exactly 4 headings");
    expect(userMessage).toContain("1. Sauce");
    expect(userMessage).toContain("2. Garnish");
    expect(userMessage).toContain("3. Prep");
    expect(userMessage).toContain("4. Finish");
    expect(recording.entries).toHaveLength(1);
  });

  it("sends a shared heading once and applies it across ingredients and steps", async () => {
    const base = await recipeWithSections(
      ["Sauce", "Garnish"],
      ["Sauce", "Garnish"],
    );
    const recording = new RecordingClient(
      new ReplayClient([
        chat(
          translatedFixture({
            sections: [
              { index: 1, text: "Sos" },
              { index: 2, text: "Dekoracja" },
            ],
          }),
        ),
      ]),
    );

    await translateImport(base.job.id, { provider: recording });

    const { lines, stepRows } = await readTranslated(base.recipe.id);
    expect(lines.map((line) => line.section)).toEqual(["Sos", "Dekoracja"]);
    expect(stepRows.map((step) => step.section)).toEqual(["Sos", "Dekoracja"]);
    const first = recording.entries[0];
    if (first?.kind !== "chat") throw new Error("expected a chat request");
    const userMessage = first.request.messages[1]?.content;
    expect(userMessage).toEqual(expect.any(String));
    expect(userMessage).toContain("return exactly 2 headings");
    expect(userMessage).toContain("1. Sauce");
    expect(userMessage).not.toContain("2. Sauce");
  });

  it("validates section count and echoed indexes through the same repair contract", async () => {
    const base = await recipeWithSections(
      ["Sauce", "Garnish"],
      ["Prep", "Finish"],
    );
    const invalidSections = [
      { index: 2, text: "Sos" },
      { index: 3, text: "Dekoracja" },
      { index: 4, text: "Przygotowanie" },
      { index: 5, text: "Finisz" },
    ];
    const replay = new ReplayClient([
      chat(translatedFixture({ sections: invalidSections })),
      chat(translatedFixture({ sections: invalidSections })),
    ]);

    const error = await translateImport(base.job.id, {
      provider: replay,
    }).catch((err: unknown) => err);
    expect(error).toMatchObject({ name: "PermanentError" });
    expect(error).toMatchObject({
      message: expect.stringContaining("4 section headings"),
    });
    const { recipe, lines, stepRows } = await readTranslated(base.recipe.id);
    expect(recipe).toMatchObject({ title: "Hunter's stew", language: "en" });
    expect(lines.map((line) => line.section)).toEqual(["Sauce", "Garnish"]);
    expect(stepRows.map((step) => step.section)).toEqual(["Prep", "Finish"]);
  });

  it("skips entirely when translate is off: no model call, source language kept", async () => {
    const base = await recipeWithContent();
    await db
      .update(schema.importJobs)
      .set({ translate: false })
      .where(eq(schema.importJobs.id, base.job.id));

    await translateImport(base.job.id, {
      provider: {
        chat: () =>
          Promise.reject(new Error("translate=off must not call chat")),
        embed: () => Promise.reject(new Error("not used")),
      },
    });

    const { recipe, lines, stepRows } = await readTranslated(base.recipe.id);
    expect(recipe!.language).toBe("en");
    expect(lines.map((line) => line.rawText)).toEqual([
      "500 g cabbage",
      "300 g sausage",
    ]);
    expect(stepRows.map((step) => step.text)).toEqual([
      "Shred the cabbage.",
      "Simmer slowly.",
    ]);
    const [job] = await db
      .select()
      .from(schema.importJobs)
      .where(eq(schema.importJobs.id, base.job.id));
    expect(job).toMatchObject({ step: "parse_ingredients" });
    expect(await usage(base.job.id)).toEqual([]);
  });

  it("skips the model when the recipe is already in the primary language", async () => {
    const base = await recipeWithContent();
    await db
      .update(schema.recipes)
      .set({ language: "pl" })
      .where(eq(schema.recipes.id, base.recipe.id));

    await translateImport(base.job.id, {
      provider: {
        chat: () =>
          Promise.reject(new Error("same-language recipe must not call chat")),
        embed: () => Promise.reject(new Error("not used")),
      },
    });

    const [job] = await db
      .select()
      .from(schema.importJobs)
      .where(eq(schema.importJobs.id, base.job.id));
    expect(job).toMatchObject({ step: "parse_ingredients" });
    const [recipe] = await db
      .select({
        language: schema.recipes.language,
        title: schema.recipes.title,
      })
      .from(schema.recipes)
      .where(eq(schema.recipes.id, base.recipe.id));
    expect(recipe).toMatchObject({ language: "pl", title: "Hunter's stew" });
  });

  it("makes exactly one repair retry on a length mismatch, then fails permanently without writing anything", async () => {
    const base = await recipeWithContent();
    // First response merges the two ingredient lines; repair drops a step.
    const replay = new ReplayClient([
      chat(
        JSON.stringify({
          title: "Bigos",
          notes: null,
          ingredients: [
            { index: 1, rawText: "500 g kapusty i 300 g kiełbasy" },
          ],
          steps: [
            { index: 1, text: "Poszatkuj." },
            { index: 2, text: "Duś." },
          ],
        }),
      ),
      chat(
        JSON.stringify({
          title: "Bigos",
          notes: null,
          ingredients: [
            { index: 1, rawText: "500 g kapusty" },
            { index: 2, rawText: "300 g kiełbasy" },
          ],
          steps: [{ index: 1, text: "Poszatkuj." }],
        }),
      ),
    ]);

    const error = await translateImport(base.job.id, {
      provider: replay,
    }).catch((err: unknown) => err);
    expect(error).toMatchObject({ name: "PermanentError" });
    expect(error).toMatchObject({
      message: expect.stringContaining("wrong number of lines"),
    });

    // Nothing persisted: the recipe keeps its source-language fields.
    const { recipe, lines, stepRows } = await readTranslated(base.recipe.id);
    expect(recipe).toMatchObject({
      title: "Hunter's stew",
      language: "en",
    });
    expect(lines).toHaveLength(2);
    expect(stepRows).toHaveLength(2);
    expect(await usage(base.job.id)).toEqual(["translate", "translate"]);
  });

  it("repairs a changed quantity with ONE deterministic repair call, then persists the faithful translation", async () => {
    const base = await recipeWithContent();
    // "500 g cabbage" -> "30 ml kapusty" is schema-valid but corrupts the
    // quantity; the deterministic check must catch it and repair.
    const recording = new RecordingClient(
      new ReplayClient([
        chat(
          translatedFixture({
            ingredients: [
              { index: 1, rawText: "30 ml kapusty" },
              { index: 2, rawText: "300 g kiełbasy" },
            ],
          }),
        ),
        chat(translatedFixture()),
      ]),
    );

    await translateImport(base.job.id, { provider: recording });

    const { lines } = await readTranslated(base.recipe.id);
    expect(lines.map((line) => line.rawText)).toEqual([
      "500 g kapusty",
      "300 g kiełbasy",
    ]);
    // The repair call fed the violation back to the model.
    const repair = recording.entries[1];
    if (repair?.kind !== "chat") throw new Error("expected a repair chat");
    const repairUser = repair.request.messages[1]?.content;
    expect(repairUser).toEqual(expect.any(String));
    expect(repairUser).toContain('ingredient line 1 "500 g cabbage"');
    expect(repairUser).toContain("30 ml kapusty");
    expect(await usage(base.job.id)).toEqual(["translate", "translate"]);
  });

  it("fails permanently when the quantity stays wrong after the repair call", async () => {
    const base = await recipeWithContent();
    const replay = new ReplayClient([
      chat(
        translatedFixture({
          ingredients: [
            { index: 1, rawText: "30 ml kapusty" },
            { index: 2, rawText: "300 g kiełbasy" },
          ],
        }),
      ),
      chat(
        translatedFixture({
          ingredients: [
            { index: 1, rawText: "1 szklanka kapusty" },
            { index: 2, rawText: "300 g kiełbasy" },
          ],
        }),
      ),
    ]);

    const error = await translateImport(base.job.id, {
      provider: replay,
    }).catch((err: unknown) => err);
    expect(error).toMatchObject({ name: "PermanentError" });
    expect(error).toMatchObject({
      message: expect.stringContaining("changed quantities or numbers"),
    });

    const { recipe, lines } = await readTranslated(base.recipe.id);
    expect(recipe).toMatchObject({ title: "Hunter's stew", language: "en" });
    expect(lines.map((line) => line.rawText)).toEqual([
      "500 g cabbage",
      "300 g sausage",
    ]);
    expect(await usage(base.job.id)).toEqual(["translate", "translate"]);
  });

  it("treats a reorder (wrong echoed index) as a schema violation the gateway repairs", async () => {
    const base = await recipeWithContent();
    const replay = new ReplayClient([
      chat(
        translatedFixture({
          ingredients: [
            { index: 2, rawText: "300 g kiełbasy" },
            { index: 1, rawText: "500 g kapusty" },
          ],
        }),
      ),
      chat(translatedFixture()),
    ]);

    await translateImport(base.job.id, { provider: replay });

    const { lines } = await readTranslated(base.recipe.id);
    expect(lines.map((line) => line.rawText)).toEqual([
      "500 g kapusty",
      "300 g kiełbasy",
    ]);
  });

  it("treats blank text and a dropped notes field as schema violations that exhaust the repair retry", async () => {
    const base = await recipeWithContent();
    const replay = new ReplayClient([
      // Notes were present in the input but come back null.
      chat(translatedFixture({ notes: null })),
      // Notes fixed, but a line comes back blank.
      chat(
        translatedFixture({
          ingredients: [
            { index: 1, rawText: "   " },
            { index: 2, rawText: "300 g kiełbasy" },
          ],
        }),
      ),
    ]);

    const error = await translateImport(base.job.id, {
      provider: replay,
    }).catch((err: unknown) => err);
    expect(error).toMatchObject({ name: "PermanentError" });
    expect(error).toMatchObject({
      message: expect.stringContaining("wrong number of lines"),
    });

    const { recipe, lines } = await readTranslated(base.recipe.id);
    expect(recipe).toMatchObject({ title: "Hunter's stew", language: "en" });
    expect(lines).toHaveLength(2);
  });

  it("fails with translateRace when the recipe was edited while the model call ran", async () => {
    const base = await recipeWithContent();
    const recording = new RecordingClient({
      chat: async () => {
        // A concurrent edit lands while the model call is in flight: title
        // changed and version bumped, exactly like recipes.update.
        await db
          .update(schema.recipes)
          .set({
            title: "Edited while translating",
            version: sql`${schema.recipes.version} + 1`,
          })
          .where(eq(schema.recipes.id, base.recipe.id));
        return {
          content: translatedFixture(),
          model: "fixture-extraction",
          promptTokens: 10,
          completionTokens: 10,
        };
      },
      embed: () => Promise.reject(new Error("not used")),
    });

    const error = await translateImport(base.job.id, {
      provider: recording,
    }).catch((err: unknown) => err);
    expect(error).toMatchObject({ name: "PermanentError" });
    expect((error as { userMessage?: { key?: string } }).userMessage?.key).toBe(
      "inbox:error.translateRace",
    );

    // The concurrent edit won; the translation wrote nothing.
    const [recipe] = await db
      .select({
        title: schema.recipes.title,
        language: schema.recipes.language,
      })
      .from(schema.recipes)
      .where(eq(schema.recipes.id, base.recipe.id));
    expect(recipe).toMatchObject({
      title: "Edited while translating",
      language: "en",
    });
    const [job] = await db
      .select()
      .from(schema.importJobs)
      .where(eq(schema.importJobs.id, base.job.id));
    expect(job!.step).toBe("translate");
  });

  it("still translates title and notes for a legacy recipe with no steps or lines", async () => {
    const base = await fixture();
    const recording = new RecordingClient(
      new ReplayClient([
        chat(
          JSON.stringify({
            title: "Bigos",
            notes: "Zimowy klasyk.",
            ingredients: [],
            steps: [],
          }),
        ),
      ]),
    );

    await translateImport(base.job.id, { provider: recording });

    const [recipe] = await db
      .select({
        title: schema.recipes.title,
        language: schema.recipes.language,
        notes: schema.recipes.notes,
      })
      .from(schema.recipes)
      .where(eq(schema.recipes.id, base.recipe.id));
    expect(recipe).toMatchObject({
      title: "Bigos",
      language: "pl",
      notes: "Zimowy klasyk.",
    });
    const [job] = await db
      .select()
      .from(schema.importJobs)
      .where(eq(schema.importJobs.id, base.job.id));
    expect(job).toMatchObject({ step: "parse_ingredients" });
  });

  it("extracts numeric tokens for the deterministic quantity check", async () => {
    expect(numericTokens("2 tbsp sugar")).toEqual(["2"]);
    expect(numericTokens("2-3 łyżki, 1½ szklanki")).toEqual([
      "1",
      "2",
      "3",
      "½",
    ]);
    expect(numericTokens("Bake at 180°C for 20.5 minutes")).toEqual([
      "180",
      "20.5",
    ]);
    expect(numericTokens("no numbers here")).toEqual([]);
  });

  it("embeds the quantity-verbatim rule and the target language in the system prompt", async () => {
    const { translateSystemPrompt } =
      await import("../../src/ai/prompts/translate.js");
    const prompt = translateSystemPrompt("pl");
    expect(prompt).toContain('ISO 639-1 code "pl"');
    expect(prompt).toContain("never convert units");
    expect(prompt).toContain("'2 tbsp' must never become '30 ml'");
    expect(prompt).toContain("Section headings are short labels");
    expect(prompt).toContain("Do not add sentence punctuation");
    expect(prompt).toContain("cottage cheese");
  });
});
