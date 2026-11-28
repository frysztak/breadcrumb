import { beforeAll, describe, expect, it } from "vitest";
import { asc, eq, sql } from "drizzle-orm";

import * as schema from "../../src/db/schema/index.js";
import { useRollback, useTestDb, type Db } from "../harness/db.js";
import { installGraphileWorkerSchema } from "../harness/queue.js";
import { ReplayClient, type FixtureEntry } from "../helpers/ai-fixtures.js";

useRollback();

let db: Db;
let makeUser: (typeof import("../harness/factories.js"))["makeUser"];
let embedImport: (typeof import("../../src/jobs/tasks/embed.js"))["embedImport"];
let embeddingInput: (typeof import("../../src/jobs/tasks/embed.js"))["embeddingInput"];
let dedupeImport: (typeof import("../../src/jobs/tasks/dedupe.js"))["dedupeImport"];
let setProvider: (typeof import("../../src/ai/client.js"))["_setProviderForTests"];

function embedFixture(vectors: number[][]): FixtureEntry {
  return {
    kind: "embed",
    request: { model: "fixture-embed", inputs: [] },
    response: { embeddings: vectors, model: "fixture-embed", promptTokens: 1 },
  };
}

function vector(first: number): number[] {
  return Array.from({ length: 1_024 }, (_, index) => (index === 0 ? first : 0));
}

async function user() {
  return makeUser(db, { email: `pipeline-${crypto.randomUUID()}@example.com` });
}

async function recipe(ownerId: string, title = "Bigos") {
  const [row] = await db
    .insert(schema.recipes)
    .values({
      title,
      language: "pl",
      state: "draft",
      importedByUserId: ownerId,
    })
    .returning();
  return row!;
}

async function importJob(
  ownerId: string,
  recipeId: string,
  overrides: Partial<typeof schema.importJobs.$inferInsert> = {},
) {
  const [row] = await db
    .insert(schema.importJobs)
    .values({
      createdByUserId: ownerId,
      inputKind: "url",
      inputRef: "https://example.com/recipe",
      recipeId,
      status: "running",
      step: "embed",
      attempts: 1,
      ...overrides,
    })
    .returning();
  return row!;
}

beforeAll(async () => {
  ({ db } = await useTestDb({ env: { EMBEDDING_MODEL: "fixture-embed" } }));
  await installGraphileWorkerSchema();
  ({ makeUser } = await import("../harness/factories.js"));
  ({ embedImport, embeddingInput } =
    await import("../../src/jobs/tasks/embed.js"));
  ({ dedupeImport } = await import("../../src/jobs/tasks/dedupe.js"));
  ({ _setProviderForTests: setProvider } =
    await import("../../src/ai/client.js"));
}, 180_000);

describe("imports.embed", () => {
  it("skips without a configured provider and still chains to dedupe", async () => {
    const owner = await user();
    const draft = await recipe(owner.id);
    const job = await importJob(owner.id, draft.id);
    const seen: string[][] = [];
    await embedImport(job.id, {
      embedInput: async (texts) => {
        seen.push(texts);
        return null;
      },
    });

    const [savedRecipe, savedJob] = await Promise.all([
      db.select().from(schema.recipes).where(eq(schema.recipes.id, draft.id)),
      db
        .select()
        .from(schema.importJobs)
        .where(eq(schema.importJobs.id, job.id)),
    ]);
    expect(savedRecipe[0]!.embedding).toBeNull();
    expect(savedJob[0]).toMatchObject({ step: "dedupe", status: "running" });
    expect(seen).toHaveLength(1);
  });

  it("writes the 1024-dimension recipe and newly-created-food vectors, then chains to dedupe", async () => {
    const owner = await user();
    const draft = await recipe(owner.id);
    const [food] = await db
      .insert(schema.foods)
      .values({
        canonicalKey: "kapusta",
        language: "pl",
        displayName: "kapusta",
      })
      .returning();
    await db.insert(schema.ingredientLines).values({
      recipeId: draft.id,
      position: 0,
      rawText: "kapusta",
      foodId: food!.id,
      matchState: "matched",
    });
    await db.insert(schema.steps).values({
      recipeId: draft.id,
      position: 0,
      text: "Duś powoli.",
    });
    const job = await importJob(owner.id, draft.id);
    setProvider(
      new ReplayClient([embedFixture([vector(1)]), embedFixture([vector(2)])]),
    );

    await embedImport(job.id);

    const [savedRecipe, savedFood, savedJob] = await Promise.all([
      db.select().from(schema.recipes).where(eq(schema.recipes.id, draft.id)),
      db.select().from(schema.foods).where(eq(schema.foods.id, food!.id)),
      db
        .select()
        .from(schema.importJobs)
        .where(eq(schema.importJobs.id, job.id)),
    ]);
    expect(savedRecipe[0]!.embedding).toMatch(/^\[1,0,/);
    expect(savedFood[0]!.embedding).toMatch(/^\[2,0,/);
    expect(savedJob[0]).toMatchObject({ step: "dedupe", status: "running" });
    const plan = await db.transaction(async (tx) => {
      await tx.execute(sql`SET enable_seqscan = off`);
      const result = await tx.execute(sql`
        EXPLAIN (FORMAT JSON)
        SELECT "id" FROM ${schema.recipes}
        ORDER BY ${schema.recipes.embedding} <=> ${`[${vector(1).join(",")}]`}::halfvec
        LIMIT 1
      `);
      return JSON.stringify(result.rows[0]);
    });
    expect(plan).toContain("recipes_embedding_vchordrq_idx");
  });

  it("uses the documented title/tag/food/notes/steps composition", async () => {
    const owner = await user();
    const draft = await recipe(owner.id, "Kapusta");
    await db
      .update(schema.recipes)
      .set({ notes: "Comfort food" })
      .where(eq(schema.recipes.id, draft.id));
    const [tag] = await db
      .insert(schema.tags)
      .values({ name: "obiad", normalisedName: "obiad" })
      .returning();
    const [food] = await db
      .insert(schema.foods)
      .values({ canonicalKey: "cebula", language: "pl", displayName: "cebula" })
      .returning();
    await db
      .insert(schema.recipeTags)
      .values({ recipeId: draft.id, tagId: tag!.id });
    await db.insert(schema.ingredientLines).values({
      recipeId: draft.id,
      position: 0,
      rawText: "cebula",
      foodId: food!.id,
      matchState: "matched",
    });
    await db
      .insert(schema.steps)
      .values({ recipeId: draft.id, position: 0, text: "Podsmaż." });

    await expect(embeddingInput(draft.id)).resolves.toBe(
      "Title: Kapusta\nTags: obiad\nFoods: cebula\nSummary: Comfort food\nPodsmaż.",
    );
  });
});

describe("imports.dedupe", () => {
  it("notifies when a legacy job without a draft reaches needs_review", async () => {
    const owner = await user();
    const [job] = await db
      .insert(schema.importJobs)
      .values({
        createdByUserId: owner.id,
        inputKind: "url",
        inputRef: "https://example.com/legacy",
        status: "running",
        step: "dedupe",
        attempts: 1,
      })
      .returning();

    await dedupeImport(job!.id);

    const [savedJob, notifications] = await Promise.all([
      db
        .select()
        .from(schema.importJobs)
        .where(eq(schema.importJobs.id, job!.id)),
      db
        .select()
        .from(schema.notifications)
        .where(eq(schema.notifications.userId, owner.id)),
    ]);
    expect(savedJob[0]).toMatchObject({
      status: "needs_review",
      recipeId: null,
    });
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({
      kind: "import_done",
      payload: { jobId: job!.id, recipeId: null },
    });
  });

  it("marks a first-time URL ready for review and notifies import_done", async () => {
    const owner = await user();
    const draft = await recipe(owner.id);
    const job = await importJob(owner.id, draft.id, { step: "dedupe" });
    await db.insert(schema.sources).values({
      kind: "web",
      importJobId: job.id,
      recipeId: draft.id,
      url: "https://www.example.com/Bigos/?utm_source=share#top",
    });

    await dedupeImport(job.id);

    const [savedJob, source, notifications] = await Promise.all([
      db
        .select()
        .from(schema.importJobs)
        .where(eq(schema.importJobs.id, job.id)),
      db
        .select()
        .from(schema.sources)
        .where(eq(schema.sources.importJobId, job.id)),
      db
        .select()
        .from(schema.notifications)
        .where(eq(schema.notifications.userId, owner.id)),
    ]);
    expect(savedJob[0]).toMatchObject({
      status: "needs_review",
      recipeId: draft.id,
    });
    expect(source[0]!.normalisedUrl).toBe("https://example.com/Bigos");
    expect(notifications).toHaveLength(1);
    expect(notifications[0]!.kind).toBe("import_done");
  });

  it("deletes the second draft, points its job at the existing library copy, and notifies import_duplicate", async () => {
    const owner = await user();
    const original = await recipe(owner.id, "Original");
    const originalJob = await importJob(owner.id, original.id, {
      step: "dedupe",
    });
    await db.insert(schema.sources).values({
      kind: "web",
      importJobId: originalJob.id,
      recipeId: original.id,
      url: "https://example.com/Bigos/?utm_source=first",
      normalisedUrl: "https://example.com/Bigos",
    });
    const duplicate = await recipe(owner.id, "Duplicate draft");
    const duplicateJob = await importJob(owner.id, duplicate.id, {
      step: "dedupe",
    });
    await db.insert(schema.sources).values({
      kind: "web",
      importJobId: duplicateJob.id,
      recipeId: duplicate.id,
      url: "https://www.example.com/Bigos/#recipe",
    });

    await dedupeImport(duplicateJob.id);

    const [savedJob, deletedDraft, notifications] = await Promise.all([
      db
        .select()
        .from(schema.importJobs)
        .where(eq(schema.importJobs.id, duplicateJob.id)),
      db
        .select()
        .from(schema.recipes)
        .where(eq(schema.recipes.id, duplicate.id)),
      db
        .select()
        .from(schema.notifications)
        .where(eq(schema.notifications.userId, owner.id))
        .orderBy(asc(schema.notifications.createdAt)),
    ]);
    expect(savedJob[0]).toMatchObject({
      status: "duplicate",
      recipeId: original.id,
    });
    expect(deletedDraft).toHaveLength(0);
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({
      kind: "import_duplicate",
      payload: { jobId: duplicateJob.id, recipeId: original.id },
    });
  });
});
