import { randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { PostgreSqlContainer } from "@testcontainers/postgresql";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import * as schema from "../../src/db/schema/index.js";

let container: StartedPostgreSqlContainer;
let db: NodePgDatabase<typeof schema>;
let pool: Pool;

beforeAll(async () => {
  container = await new PostgreSqlContainer(
    "tensorchord/vchord-postgres:pg18-v1.1.1",
  ).start();
  process.env.DATABASE_URL = container.getConnectionUri();
  ({ db, pool } = await import("../../src/db/client.js"));
  await migrate(db, {
    migrationsFolder: fileURLToPath(
      new URL("../../src/db/migrations", import.meta.url),
    ),
  });
}, 180_000);

afterAll(async () => {
  await pool.end();
  await container.stop();
}, 60_000);

const hash = () => randomBytes(32).toString("hex");

async function user(prefix: string) {
  const [row] = await db
    .insert(schema.users)
    .values({
      email: `${prefix}-${randomUUID()}@example.com`,
      passwordHash: "hash",
      displayName: prefix,
    })
    .returning();
  return row;
}

describe("database behavioural contracts", () => {
  it("enforces auth defaults, case-insensitive identity, and owned-token cascades", async () => {
    const suffix = randomUUID();
    const [created] = await db
      .insert(schema.users)
      .values({
        email: `Ada-${suffix}@example.com`,
        passwordHash: "hash",
        displayName: "Ada",
      })
      .returning();

    expect(created).toMatchObject({
      role: "user",
      unitPref: "metric",
      uiLanguage: "en",
    });
    await expect(
      db.insert(schema.users).values({
        email: `ada-${suffix}@EXAMPLE.COM`,
        passwordHash: "hash",
        displayName: "duplicate",
      }),
    ).rejects.toMatchObject({
      cause: { message: expect.stringMatching(/duplicate key/i) },
    });

    await db.insert(schema.sessions).values({
      tokenHash: hash(),
      userId: created.id,
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    await db.insert(schema.apiTokens).values({
      userId: created.id,
      tokenHash: hash(),
      name: "capture",
      scope: "capture",
    });
    await db.delete(schema.users).where(eq(schema.users.id, created.id));

    expect(
      await db
        .select()
        .from(schema.sessions)
        .where(eq(schema.sessions.userId, created.id)),
    ).toEqual([]);
    expect(
      await db
        .select()
        .from(schema.apiTokens)
        .where(eq(schema.apiTokens.userId, created.id)),
    ).toEqual([]);
  });

  it("scopes food keys by language, cascades food details, and enforces unit references", async () => {
    const key = `milk-${randomUUID()}`;
    await db.insert(schema.foods).values([
      { canonicalKey: key, language: "en", displayName: "milk" },
      { canonicalKey: key, language: "pl", displayName: "mleko" },
    ]);
    await expect(
      db.insert(schema.foods).values({
        canonicalKey: key,
        language: "pl",
        displayName: "duplicate",
      }),
    ).rejects.toMatchObject({
      cause: { message: expect.stringMatching(/duplicate key/i) },
    });

    const [food] = await db
      .insert(schema.foods)
      .values({
        canonicalKey: `butter-${randomUUID()}`,
        language: "en",
        displayName: "butter",
      })
      .returning();
    await db.insert(schema.foodAliases).values({
      foodId: food.id,
      name: `alias-${randomUUID()}`,
      source: "user",
    });
    await db.insert(schema.foodNutrition).values({
      foodId: food.id,
      source: "test",
      per100: "100",
    });
    await db.insert(schema.foodMeasures).values({
      foodId: food.id,
      kind: "package",
      label: "200 g",
      grams: "200",
      source: "user",
    });
    await db.delete(schema.foods).where(eq(schema.foods.id, food.id));
    expect(
      await db
        .select()
        .from(schema.foodAliases)
        .where(eq(schema.foodAliases.foodId, food.id)),
    ).toEqual([]);
    expect(
      await db
        .select()
        .from(schema.foodNutrition)
        .where(eq(schema.foodNutrition.foodId, food.id)),
    ).toEqual([]);
    expect(
      await db
        .select()
        .from(schema.foodMeasures)
        .where(eq(schema.foodMeasures.foodId, food.id)),
    ).toEqual([]);

    const unit = `contract-${randomUUID()}`;
    await db.insert(schema.units).values({
      code: unit,
      language: "en",
      kind: "mass",
      toBase: "1",
      displayName: "contract unit",
    });
    const [recipe] = await db
      .insert(schema.recipes)
      .values({ title: "Unit contract" })
      .returning();
    await db.insert(schema.ingredientLines).values({
      recipeId: recipe.id,
      position: 0,
      rawText: "1 contract unit",
      unit,
    });
    await expect(
      db.insert(schema.ingredientLines).values({
        recipeId: recipe.id,
        position: 1,
        rawText: "bad unit",
        unit: `missing-${randomUUID()}`,
      }),
    ).rejects.toMatchObject({
      cause: { message: expect.stringMatching(/foreign key constraint/i) },
    });
  });

  it("supports recipe round-trips, generated search, image links, URL dedupe, and child cascades", async () => {
    const owner = await user("recipe-owner");
    const [recipe] = await db
      .insert(schema.recipes)
      .values({ title: "Rosół", notes: "polish chicken soup" })
      .returning();
    expect(String(recipe.searchTsv)).toContain("polish");

    await db.insert(schema.ingredientLines).values({
      recipeId: recipe.id,
      position: 0,
      rawText: "sól do smaku",
      quantityMin: null,
      quantityMax: null,
    });
    await db.insert(schema.steps).values({
      recipeId: recipe.id,
      position: 0,
      text: "Simmer",
    });
    const [blob] = await db
      .insert(schema.blobs)
      .values({
        sha256: hash(),
        size: 1,
        mime: "image/jpeg",
        backendKey: `contract/${randomUUID()}`,
      })
      .returning();
    const [image] = await db
      .insert(schema.recipeImages)
      .values({ recipeId: recipe.id, blobId: blob.id, position: 0 })
      .returning();
    await db
      .update(schema.recipes)
      .set({ mainImageId: image.id })
      .where(eq(schema.recipes.id, recipe.id));

    const normalisedUrl = `example.com/${randomUUID()}`;
    await db.insert(schema.sources).values({
      kind: "web",
      url: `https://${normalisedUrl}`,
      normalisedUrl,
    });
    await expect(
      db.insert(schema.sources).values({
        kind: "web",
        url: `http://${normalisedUrl}`,
        normalisedUrl,
      }),
    ).rejects.toMatchObject({
      cause: { message: expect.stringMatching(/duplicate key/i) },
    });
    await db
      .insert(schema.sources)
      .values([{ kind: "image" }, { kind: "video" }]);

    const [tag] = await db
      .insert(schema.tags)
      .values({
        name: `tag-${randomUUID()}`,
        normalisedName: `tag-${randomUUID()}`,
      })
      .returning();
    await db
      .insert(schema.recipeTags)
      .values({ recipeId: recipe.id, tagId: tag.id });
    await db.insert(schema.comments).values({
      recipeId: recipe.id,
      userId: owner.id,
      body: "good",
    });

    await db.delete(schema.recipes).where(eq(schema.recipes.id, recipe.id));
    const childCounts = await Promise.all([
      db
        .select()
        .from(schema.ingredientLines)
        .where(eq(schema.ingredientLines.recipeId, recipe.id)),
      db
        .select()
        .from(schema.steps)
        .where(eq(schema.steps.recipeId, recipe.id)),
      db
        .select()
        .from(schema.recipeImages)
        .where(eq(schema.recipeImages.recipeId, recipe.id)),
      db
        .select()
        .from(schema.recipeTags)
        .where(eq(schema.recipeTags.recipeId, recipe.id)),
      db
        .select()
        .from(schema.comments)
        .where(eq(schema.comments.recipeId, recipe.id)),
    ]);
    expect(childCounts).toEqual([[], [], [], [], []]);
  });

  it("keeps inbox/audit history while cascading private user data", async () => {
    const owner = await user("pipeline-owner");
    const [recipe] = await db
      .insert(schema.recipes)
      .values({ title: "Pipeline contract" })
      .returning();
    const [job] = await db
      .insert(schema.importJobs)
      .values({
        createdByUserId: owner.id,
        inputKind: "url",
        inputRef: "https://example.com/recipe",
        recipeId: recipe.id,
      })
      .returning();
    expect(job).toMatchObject({
      status: "queued",
      translate: true,
      attempts: 0,
    });

    await db.delete(schema.recipes).where(eq(schema.recipes.id, recipe.id));
    const [survivingJob] = await db
      .select()
      .from(schema.importJobs)
      .where(eq(schema.importJobs.id, job.id));
    expect(survivingJob.recipeId).toBeNull();

    await db.insert(schema.collections).values({
      ownerUserId: owner.id,
      name: "Private collection",
    });
    await db.insert(schema.notifications).values({
      userId: owner.id,
      kind: "import.done",
      payload: { jobId: job.id },
    });
    const [usage] = await db
      .insert(schema.aiUsage)
      .values({
        userId: owner.id,
        jobId: job.id,
        task: "structure",
        model: "fixture",
      })
      .returning();

    await db.delete(schema.users).where(eq(schema.users.id, owner.id));
    expect(
      await db
        .select()
        .from(schema.importJobs)
        .where(eq(schema.importJobs.createdByUserId, owner.id)),
    ).toEqual([]);
    expect(
      await db
        .select()
        .from(schema.collections)
        .where(eq(schema.collections.ownerUserId, owner.id)),
    ).toEqual([]);
    expect(
      await db
        .select()
        .from(schema.notifications)
        .where(eq(schema.notifications.userId, owner.id)),
    ).toEqual([]);
    const [audit] = await db
      .select()
      .from(schema.aiUsage)
      .where(eq(schema.aiUsage.id, usage.id));
    expect(audit).toMatchObject({ userId: null, jobId: job.id });
  });
});
