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
  it("skips the model for a clean JSON-LD map, creates the draft, links its source, and follows translate=false", async () => {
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
        servings: 4,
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
      servings: "4",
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
    expect(line.every((item) => item.matchState === "unmatched")).toBe(true);
    expect(step.map((item) => item.text)).toEqual(["Poszatkuj.", "Duś."]);
    expect(image).toHaveLength(1);
    expect(recipe!.mainImageId).toBe(image[0]!.id);
  });

  it("uses reader text and preserves model ingredient rawText verbatim", async () => {
    const { row: importJob } = await job({
      inputKind: "text",
      readerText: "ignored fallback",
    });
    await source(importJob.id, {
      readerText:
        "Soup recipe\n- 1 cup TOMATOES, chopped\n- pinch of salt\nCook slowly.",
    });
    const replay = new ReplayClient([
      chat(
        JSON.stringify({
          title: "Tomato Soup",
          language: "en",
          servings: null,
          notes: null,
          ingredients: [
            { rawText: "1 cup TOMATOES, chopped" },
            { rawText: "pinch of salt" },
          ],
          steps: [{ text: "Cook slowly." }],
        }),
      ),
    ]);

    await structureImport(importJob.id, { provider: replay });
    const [savedJob] = await db
      .select()
      .from(schema.importJobs)
      .where(eq(schema.importJobs.id, importJob.id));
    const lines = await db
      .select({ rawText: schema.ingredientLines.rawText })
      .from(schema.ingredientLines)
      .where(eq(schema.ingredientLines.recipeId, savedJob!.recipeId!))
      .orderBy(asc(schema.ingredientLines.position));
    expect(lines.map((line) => line.rawText)).toEqual([
      "1 cup TOMATOES, chopped",
      "pinch of salt",
    ]);
  });

  it("sends sparse structured metadata together with recovered reader text", async () => {
    const { row: importJob } = await job({ extractionPath: "reader_text" });
    await source(importJob.id, {
      structuredData: { name: "Chili sin carne", prepTime: "180M" },
      readerText:
        "Chili sin carne\n\n## Składniki\n- 1 szklanka fasoli\n- 1 cebula\n\n## Przygotowanie\n1. Duś razem.",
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
              { rawText: "1 szklanka fasoli" },
              { rawText: "1 cebula" },
            ],
            steps: [{ text: "Duś razem." }],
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
    expect(userMessage).toContain("- 1 szklanka fasoli");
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

  it("rejects a schema-valid news article without a second model call", async () => {
    const { row: importJob } = await job();
    await source(importJob.id, { readerText: "A long news story." });
    const replay = new ReplayClient([
      chat(
        JSON.stringify({
          title: "Daily news",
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
    });
    const usage = await db
      .select()
      .from(schema.aiUsage)
      .where(eq(schema.aiUsage.jobId, importJob.id));
    expect(usage).toHaveLength(1);
  });

  it("caps reader text while retaining later list-shaped lines", () => {
    const body = `${"intro ".repeat(8_000)}\n- later ingredient\n1. Later step`;
    const result = truncateReaderText(body);
    expect(result.length).toBeLessThanOrEqual(32_000);
    expect(result).toContain("- later ingredient");
    expect(result).toContain("1. Later step");
  });
});
