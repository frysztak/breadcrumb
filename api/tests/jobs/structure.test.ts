import { beforeAll, describe, expect, it } from "vitest";
import { asc, eq } from "drizzle-orm";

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
let structureImport: (typeof import("../../src/jobs/tasks/structure.js"))["structureImport"];
let truncateReaderText: (typeof import("../../src/jobs/tasks/structure.js"))["truncateReaderText"];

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

async function job(
  overrides: Partial<typeof schema.importJobs.$inferInsert> = {},
) {
  const user = await makeUser(db, {
    email: `structure-${crypto.randomUUID()}@example.com`,
  });
  const [row] = await db
    .insert(schema.importJobs)
    .values({
      createdByUserId: user.id,
      inputKind: "url",
      inputRef: "https://example.com/recipe",
      status: "running",
      step: "structure",
      attempts: 1,
      translate: false,
      ...overrides,
    })
    .returning();
  return { user, row: row! };
}

async function source(
  jobId: string,
  overrides: Partial<typeof schema.sources.$inferInsert> = {},
) {
  const [row] = await db
    .insert(schema.sources)
    .values({ kind: "web", importJobId: jobId, ...overrides })
    .returning();
  return row!;
}

beforeAll(async () => {
  ({ db } = await useTestDb({
    env: { MODEL_EXTRACTION: "fixture-extraction" },
  }));
  await installGraphileWorkerSchema();
  ({ makeUser } = await import("../harness/factories.js"));
  ({ structureImport, truncateReaderText } =
    await import("../../src/jobs/tasks/structure.js"));
  // structure chains to imports.parse_ingredients inside its transaction;
  // the real task registers itself in its own module (2dn.6) — import it so
  // the registry knows the name.
  await import("../../src/jobs/tasks/parse-ingredients.js");
}, 180_000);

describe("imports.structure", () => {
  it("keeps mapped-only legacy sources working, links their draft, and follows translate=false", async () => {
    const { row: importJob } = await job();
    const originalImage = crypto.randomUUID();
    await db.insert(schema.blobs).values({
      id: originalImage,
      sha256: "a".repeat(64),
      size: 1,
      mime: "image/jpeg",
      backendKey: "image/a",
    });
    const src = await source(importJob.id, {
      mappedData: {
        title: "Bigos",
        language: "pl",
        servings: "8 - 10 kotletów",
        notes: "Klasyczny.",
        ingredients: ["500 g kapusty", "300 g kiełbasy"],
        steps: ["Poszatkuj.", "Duś."],
      },
    });
    await db.insert(schema.sourceImages).values({
      sourceId: src.id,
      blobId: originalImage,
      position: 0,
    });

    await structureImport(importJob.id, {
      provider: {
        chat: () => Promise.reject(new Error("clean map must not call chat")),
        embed: () => Promise.reject(new Error("not used")),
      },
    });

    const [savedJob] = await db
      .select()
      .from(schema.importJobs)
      .where(eq(schema.importJobs.id, importJob.id));
    expect(savedJob).toMatchObject({ step: "parse_ingredients" });
    const recipeId = savedJob!.recipeId!;
    const [recipe] = await db
      .select()
      .from(schema.recipes)
      .where(eq(schema.recipes.id, recipeId));
    expect(recipe).toMatchObject({
      title: "Bigos",
      language: "pl",
      servings: "8 - 10 kotletów",
      state: "draft",
      importedByUserId: importJob.createdByUserId,
    });
    const [linked] = await db
      .select({ recipeId: schema.sources.recipeId })
      .from(schema.sources)
      .where(eq(schema.sources.id, src.id));
    expect(linked!.recipeId).toBe(recipeId);
    const [line, step, image] = await Promise.all([
      db
        .select()
        .from(schema.ingredientLines)
        .where(eq(schema.ingredientLines.recipeId, recipeId))
        .orderBy(asc(schema.ingredientLines.position)),
      db
        .select()
        .from(schema.steps)
        .where(eq(schema.steps.recipeId, recipeId))
        .orderBy(asc(schema.steps.position)),
      db
        .select()
        .from(schema.recipeImages)
        .where(eq(schema.recipeImages.recipeId, recipeId)),
    ]);
    expect(line.map((item) => item.rawText)).toEqual([
      "500 g kapusty",
      "300 g kiełbasy",
    ]);
    expect(line.map((item) => item.section)).toEqual([null, null]);
    expect(line.every((item) => item.matchState === "unmatched")).toBe(true);
    expect(step.map((item) => item.text)).toEqual(["Poszatkuj.", "Duś."]);
    expect(step.map((item) => item.section)).toEqual([null, null]);
    expect(image).toHaveLength(1);
    expect(recipe!.mainImageId).toBe(image[0]!.id);
  });

  it("uses page text to complete clean structured data through the LLM", async () => {
    const { row: importJob } = await job({ extractionPath: "jsonld_clean" });
    await source(importJob.id, {
      structuredData: {
        "@type": "Recipe",
        name: "Bigos",
        recipeIngredient: ["kapusta", "kiełbasa"],
        recipeInstructions: "Duś.",
      },
      mappedData: {
        title: "Bigos",
        language: "pl",
        servings: null,
        notes: null,
        ingredients: ["kapusta", "kiełbasa"],
        steps: ["Duś."],
      },
      readerText:
        "Bigos\n\n## Składniki\n\n- 500 g kapusty\n- 300 g kiełbasy\n\n## Przygotowanie\n1. Duś.",
    });
    const recording = new RecordingClient(
      new ReplayClient([
        chat(
          JSON.stringify({
            title: "Bigos",
            language: "pl",
            servings: null,
            notes: null,
            ingredients: [
              { rawText: "500 g kapusty", section: "Składniki" },
              { rawText: "300 g kiełbasy", section: "Składniki" },
            ],
            steps: [{ text: "Duś.", section: "Przygotowanie" }],
          }),
        ),
      ]),
    );

    await structureImport(importJob.id, { provider: recording });

    const first = recording.entries[0];
    expect(first?.kind).toBe("chat");
    if (first?.kind !== "chat") throw new Error("expected a chat request");
    const userMessage = first.request.messages[1]?.content;
    expect(userMessage).toEqual(expect.any(String));
    expect(userMessage).toContain("Structured recipe data");
    expect(userMessage).toContain('"recipeIngredient":["kapusta","kiełbasa"]');
    expect(userMessage).toContain("Page text:");
    expect(userMessage).toContain("500 g kapusty");

    const [savedJob] = await db
      .select({ recipeId: schema.importJobs.recipeId })
      .from(schema.importJobs)
      .where(eq(schema.importJobs.id, importJob.id));
    const recipeId = savedJob!.recipeId!;
    const ingredients = await db
      .select({ rawText: schema.ingredientLines.rawText })
      .from(schema.ingredientLines)
      .where(eq(schema.ingredientLines.recipeId, recipeId))
      .orderBy(schema.ingredientLines.position);
    expect(ingredients.map((line) => line.rawText)).toEqual([
      "500 g kapusty",
      "300 g kiełbasy",
    ]);
  });

  it("sends sparse structured metadata together with recovered reader text", async () => {
    const { row: importJob } = await job({ extractionPath: "reader_text" });
    await source(importJob.id, {
      structuredData: { name: "Chili sin carne", prepTime: "180M" },
      readerText:
        "Chili sin carne\n\n## Składniki\n\nCiasto:\n- 1 szklanka fasoli\n\nKrem:\n- 1 cebula\n\n## Przygotowanie\n1. Duś razem.",
    });
    const recording = new RecordingClient(
      new ReplayClient([
        chat(
          JSON.stringify({
            title: "Chili sin carne",
            language: "pl",
            servings: null,
            notes: null,
            ingredients: [
              { rawText: "1 szklanka fasoli", section: "Ciasto:" },
              { rawText: "1 cebula", section: "Krem:" },
            ],
            steps: [{ text: "Duś razem.", section: "Przygotowanie" }],
          }),
        ),
      ]),
    );

    await structureImport(importJob.id, { provider: recording });

    const first = recording.entries[0];
    expect(first?.kind).toBe("chat");
    if (first?.kind !== "chat") throw new Error("expected a chat request");
    const userMessage = first.request.messages[1]?.content;
    expect(userMessage).toEqual(expect.any(String));
    expect(userMessage).toContain('"prepTime":"180M"');
    expect(userMessage).toContain("Ciasto:");
    expect(userMessage).toContain("Krem:");
    expect(userMessage).toContain("- 1 szklanka fasoli");

    const [savedJob] = await db
      .select({ recipeId: schema.importJobs.recipeId })
      .from(schema.importJobs)
      .where(eq(schema.importJobs.id, importJob.id));
    const recipeId = savedJob!.recipeId!;
    const [savedIngredients, savedSteps] = await Promise.all([
      db
        .select({
          rawText: schema.ingredientLines.rawText,
          section: schema.ingredientLines.section,
        })
        .from(schema.ingredientLines)
        .where(eq(schema.ingredientLines.recipeId, recipeId))
        .orderBy(schema.ingredientLines.position),
      db
        .select({ text: schema.steps.text, section: schema.steps.section })
        .from(schema.steps)
        .where(eq(schema.steps.recipeId, recipeId))
        .orderBy(schema.steps.position),
    ]);
    expect(savedIngredients.map((line) => line.section)).toEqual([
      "Ciasto",
      "Krem",
    ]);
    expect(savedSteps).toEqual([
      { text: "Duś razem.", section: "Przygotowanie" },
    ]);
  });

  it("extracts a messy chat paste with the text-capture prompt", async () => {
    const { row: importJob } = await job({
      inputKind: "text",
      inputRef: null,
      readerText:
        "Marta 10:12 — does anyone have dinner ideas?\nQuoted reply: try soup!\n\nSam: Lentil soup\nIngredients: 250 g lentils; 1 onion; 2 tbsp oil\nMethod: Fry the onion, add lentils and simmer.\n\nSent from my phone — unrelated sign-off",
    });
    const recording = new RecordingClient(
      new ReplayClient([
        chat(
          JSON.stringify({
            title: "Lentil soup",
            language: "en",
            servings: null,
            notes: null,
            ingredients: [
              { rawText: "250 g lentils", section: "Ingredients" },
              { rawText: "1 onion", section: "Ingredients" },
              { rawText: "2 tbsp oil", section: "Ingredients" },
            ],
            steps: [
              {
                text: "Fry the onion, add lentils and simmer.",
                section: "Method",
              },
            ],
          }),
        ),
      ]),
    );

    await structureImport(importJob.id, { provider: recording });

    const first = recording.entries[0];
    expect(first?.kind).toBe("chat");
    if (first?.kind !== "chat") throw new Error("expected a chat request");
    expect(first.request.messages[0]?.content).toContain(
      "unstructured human text",
    );
    expect(first.request.messages[0]?.content).toContain(
      "first complete recipe",
    );
    expect(first.request.messages[1]?.content).toContain(
      "Pasted text (unstructured input):",
    );

    const [savedJob] = await db
      .select({ recipeId: schema.importJobs.recipeId })
      .from(schema.importJobs)
      .where(eq(schema.importJobs.id, importJob.id));
    const ingredients = await db
      .select({ rawText: schema.ingredientLines.rawText })
      .from(schema.ingredientLines)
      .where(eq(schema.ingredientLines.recipeId, savedJob!.recipeId!))
      .orderBy(schema.ingredientLines.position);
    expect(ingredients.map((line) => line.rawText)).toEqual([
      "250 g lentils",
      "1 onion",
      "2 tbsp oil",
    ]);
  });

  it("combines labelled Instagram caption and transcript with the video prompt", async () => {
    const { row: importJob } = await job({
      inputKind: "video",
      inputRef: "https://www.instagram.com/reel/RECIPE/",
    });
    await source(importJob.id, {
      kind: "video",
      structuredData: {
        platform: "instagram",
        id: "RECIPE",
        caption: "Ingredients: 200 g flour, 120 ml water, 1 tsp salt.",
        hasAudio: true,
      },
      readerText:
        "Instagram caption:\nIngredients: 200 g flour, 120 ml water, 1 tsp salt.\n\nSpoken audio transcript:\nMix everything and cook in a dry pan.",
    });
    const recording = new RecordingClient(
      new ReplayClient([
        chat(
          JSON.stringify({
            title: "Quick flatbread",
            language: "en",
            servings: null,
            notes: null,
            ingredients: [
              { rawText: "200 g flour", section: null },
              { rawText: "120 ml water", section: null },
              { rawText: "1 tsp salt", section: null },
            ],
            steps: [
              { text: "Mix everything and cook in a dry pan.", section: null },
            ],
          }),
        ),
      ]),
    );

    await structureImport(importJob.id, { provider: recording });

    const first = recording.entries[0];
    expect(first?.kind).toBe("chat");
    if (first?.kind !== "chat") throw new Error("expected a chat request");
    expect(first.request.messages[0]?.content).toContain(
      "Instagram caption and a spoken-audio transcript",
    );
    expect(first.request.messages[0]?.content).toContain(
      "do not invent or visually infer",
    );
    expect(first.request.messages[1]?.content).toContain(
      "Social-video source text",
    );
    expect(first.request.messages[1]?.content).toContain(
      "Spoken audio transcript:",
    );
    expect(first.request.messages[1]?.content).not.toContain(
      "Structured recipe data",
    );
  });

  it("handles prose-only pasted recipes by splitting inline ingredients", async () => {
    const { row: importJob } = await job({
      inputKind: "text",
      inputRef: null,
      readerText:
        "Tomato pasta. Ingredients are 250 g spaghetti, 2 tbsp olive oil and 1 clove garlic. Boil the spaghetti, then toss everything with the oil and garlic.",
    });
    const recording = new RecordingClient(
      new ReplayClient([
        chat(
          JSON.stringify({
            title: "Tomato pasta",
            language: "en",
            servings: null,
            notes: null,
            ingredients: [
              { rawText: "250 g spaghetti", section: null },
              { rawText: "2 tbsp olive oil", section: null },
              { rawText: "1 clove garlic", section: null },
            ],
            steps: [
              {
                text: "Boil the spaghetti, then toss everything with the oil and garlic.",
                section: null,
              },
            ],
          }),
        ),
      ]),
    );

    await structureImport(importJob.id, { provider: recording });

    const first = recording.entries[0];
    expect(first?.kind).toBe("chat");
    if (first?.kind !== "chat") throw new Error("expected a chat request");
    expect(first.request.messages[0]?.content).toContain("no line structure");
    const [savedJob] = await db
      .select({ recipeId: schema.importJobs.recipeId })
      .from(schema.importJobs)
      .where(eq(schema.importJobs.id, importJob.id));
    const steps = await db
      .select({ text: schema.steps.text })
      .from(schema.steps)
      .where(eq(schema.steps.recipeId, savedJob!.recipeId!));
    expect(steps.map((step) => step.text)).toEqual([
      "Boil the spaghetti, then toss everything with the oil and garlic.",
    ]);
  });

  it("fails a pasted non-recipe with the noRecipe error", async () => {
    const { row: importJob } = await job({
      inputKind: "text",
      inputRef: null,
      readerText: "A conversation about the weather and weekend plans.",
    });
    const replay = new ReplayClient([
      chat(
        JSON.stringify({
          title: "",
          language: "en",
          servings: null,
          notes: null,
          ingredients: [],
          steps: [],
        }),
      ),
    ]);

    const error = await structureImport(importJob.id, {
      provider: replay,
    }).catch((err: unknown) => err);
    expect(error).toMatchObject({
      message: "the page did not contain a recognisable recipe",
      userMessage: { key: "inbox:error.pageNoRecipe" },
    });
  });

  it("makes exactly one repair retry, then fails with the recognisable-recipe message", async () => {
    const { row: importJob } = await job();
    await source(importJob.id, { readerText: "not structured enough" });
    const replay = new ReplayClient([
      chat('{"title":"Soup","language":"en"}'),
      chat('{"ingredients":"not an array"}'),
    ]);

    const error = await structureImport(importJob.id, {
      provider: replay,
    }).catch((err: unknown) => err);
    expect(error).toMatchObject({
      message: "the page did not contain a recognisable recipe",
    });
    const usage = await db
      .select()
      .from(schema.aiUsage)
      .where(eq(schema.aiUsage.jobId, importJob.id));
    expect(usage).toHaveLength(2);
  });

  it("caps reader text while retaining later list-shaped lines", () => {
    const body = `${"intro ".repeat(8_000)}\n- later ingredient\n1. Later step`;
    const result = truncateReaderText(body);
    expect(result.length).toBeLessThanOrEqual(32_000);
    expect(result).toContain("- later ingredient");
    expect(result).toContain("1. Later step");
  });

  it("retains the end of a long unstructured paste", () => {
    const body = `${"chat chatter ".repeat(3_000)}${"earlier notes ".repeat(2_000)}\nRecipe at the end: 1 onion, 2 tbsp oil.`;
    const result = truncateReaderText(body, { preserveTail: true });
    expect(result.length).toBeLessThanOrEqual(32_000);
    expect(result).toContain("Recipe at the end: 1 onion, 2 tbsp oil.");
  });
});
