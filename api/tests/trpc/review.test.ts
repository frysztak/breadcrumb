import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";

import * as schema from "../../src/db/schema/index.js";
import type { RecipeInput } from "../../src/domain/recipes/schemas.js";
import { useRollback, useTestDb, type Db } from "../harness/db.js";

useRollback();

type CallAs = (typeof import("../harness/caller.js"))["callAs"];

let db: Db;
let caller: ReturnType<CallAs>;
let user: NonNullable<import("../../src/context.js").Context["user"]>;
let makeUser: (typeof import("../harness/factories.js"))["makeUser"];

function document(overrides: Partial<RecipeInput> = {}): RecipeInput {
  return {
    title: "Review me",
    state: "draft",
    tags: [],
    steps: [{ position: 0, text: "Cook it" }],
    ingredients: [
      { position: 0, rawText: "one onion", matchState: "unmatched" },
    ],
    ...overrides,
  };
}

async function makeReviewJob(recipeId: string) {
  const [job] = await db
    .insert(schema.importJobs)
    .values({
      createdByUserId: user.id,
      inputKind: "text",
      inputRef: "review fixture",
      status: "needs_review",
      step: "dedupe",
      recipeId,
    })
    .returning();
  return job!;
}

async function seedFood(id: string, displayName: string, language = "en") {
  await db
    .insert(schema.foods)
    .values({ id, canonicalKey: id, displayName, language });
}

beforeAll(async () => {
  ({ db } = await useTestDb());
  const { callAs } = await import("../harness/caller.js");
  const factories = await import("../harness/factories.js");
  ({ makeUser } = factories);
  user = await makeUser(db, { email: "review-user@example.com" });
  caller = callAs(user, db);
}, 180_000);

describe("recipes.saveReview", () => {
  it("updates the recipe and atomically accepts the import", async () => {
    const recipe = await caller.recipes.create(document());
    const job = await makeReviewJob(recipe.id);

    const result = await caller.recipes.saveReview({
      jobId: job.id,
      version: recipe.version,
      action: "reviewed",
      patch: document({
        title: "Checked recipe",
        servings: "8 - 10 kotletów",
      }),
    });

    expect(result).toMatchObject({
      stale: false,
      recipe: { state: "reviewed" },
    });
    expect(result.recipe.title).toBe("Checked recipe");
    expect(result.recipe.servings).toBe("8 - 10 kotletów");
    const [savedJob] = await db
      .select({ status: schema.importJobs.status })
      .from(schema.importJobs)
      .where(eq(schema.importJobs.id, job.id));
    expect(savedJob).toEqual({ status: "done" });
  });

  it("keeps a draft import in needs_review", async () => {
    const recipe = await caller.recipes.create(document());
    const job = await makeReviewJob(recipe.id);

    const result = await caller.recipes.saveReview({
      jobId: job.id,
      version: recipe.version,
      action: "draft",
      patch: document({ title: "Saved draft" }),
    });

    expect(result.recipe).toMatchObject({
      title: "Saved draft",
      state: "draft",
    });
    const [savedJob] = await db
      .select({ status: schema.importJobs.status })
      .from(schema.importJobs)
      .where(eq(schema.importJobs.id, job.id));
    expect(savedJob).toEqual({ status: "needs_review" });
  });

  it("reports stale after an intervening edit while still accepting the import", async () => {
    const recipe = await caller.recipes.create(document());
    const job = await makeReviewJob(recipe.id);
    await caller.recipes.update({
      id: recipe.id,
      version: recipe.version,
      patch: document({ title: "Changed elsewhere" }),
    });

    const result = await caller.recipes.saveReview({
      jobId: job.id,
      version: recipe.version,
      action: "reviewed",
      patch: document({ title: "Review wins" }),
    });

    expect(result).toMatchObject({
      stale: true,
      recipe: { title: "Review wins" },
    });
    const [savedJob] = await db
      .select({ status: schema.importJobs.status })
      .from(schema.importJobs)
      .where(eq(schema.importJobs.id, job.id));
    expect(savedJob).toEqual({ status: "done" });
  });
});

describe("candidate suggestions (2dn.22)", () => {
  it("byId resolves persisted candidate ids to display names, in order", async () => {
    await seedFood(
      "00000000-0000-4000-8000-000000000101",
      "cream cheese",
    );
    await seedFood(
      "00000000-0000-4000-8000-000000000102",
      "cottage cheese",
    );
    const recipe = await caller.recipes.create(
      document({
        ingredients: [
          {
            position: 0,
            rawText: "cheese",
            matchState: "unmatched",
            candidateFoodIds: [
              "00000000-0000-4000-8000-000000000101",
              "00000000-0000-4000-8000-000000000102",
            ],
          },
          {
            position: 1,
            rawText: "kurkumy",
            matchState: "unmatched",
            candidateFoodNames: ["kurkuma", "kurkuma mielona"],
          },
        ],
      }),
    );

    const loaded = await caller.recipes.byId({ id: recipe.id });

    expect(loaded.ingredientLines[0]).toMatchObject({
      matchState: "unmatched",
      candidateFoods: [
        { id: "00000000-0000-4000-8000-000000000101", displayName: "cream cheese" },
        {
          id: "00000000-0000-4000-8000-000000000102",
          displayName: "cottage cheese",
        },
      ],
      candidateFoodNames: [],
    });
    expect(loaded.ingredientLines[1]).toMatchObject({
      matchState: "unmatched",
      candidateFoods: [],
      candidateFoodNames: ["kurkuma", "kurkuma mielona"],
    });
  });

  it("saveReview round-trips candidate ids so a draft save keeps the chips", async () => {
    await seedFood(
      "00000000-0000-4000-8000-000000000201",
      "cream cheese",
    );
    const recipe = await caller.recipes.create(
      document({
        ingredients: [
          {
            position: 0,
            rawText: "cheese",
            matchState: "unmatched",
            candidateFoodIds: [
              "00000000-0000-4000-8000-000000000201",
            ],
          },
        ],
      }),
    );
    const job = await makeReviewJob(recipe.id);

    const result = await caller.recipes.saveReview({
      jobId: job.id,
      version: recipe.version,
      action: "draft",
      patch: document({
        ingredients: [
          {
            position: 0,
            rawText: "cheese",
            matchState: "unmatched",
            candidateFoodIds: [
              "00000000-0000-4000-8000-000000000201",
            ],
            candidateFoodNames: ["cream cheese"],
          },
        ],
      }),
    });

    expect(result.recipe.ingredientLines[0]).toMatchObject({
      matchState: "unmatched",
      candidateFoods: [
        { id: "00000000-0000-4000-8000-000000000201", displayName: "cream cheese" },
      ],
      candidateFoodNames: ["cream cheese"],
    });
  });

  it("a candidate merged away since match time simply does not render", async () => {
    const recipe = await caller.recipes.create(
      document({
        ingredients: [
          {
            position: 0,
            rawText: "cheese",
            matchState: "unmatched",
            candidateFoodIds: [
              "00000000-0000-4000-8000-000000000301",
            ],
          },
        ],
      }),
    );

    const loaded = await caller.recipes.byId({ id: recipe.id });

    expect(loaded.ingredientLines[0]).toMatchObject({
      candidateFoods: [],
    });
  });
});

describe("recipes.discardReview", () => {
  it("deletes the draft and hides its import job", async () => {
    const recipe = await caller.recipes.create(document());
    const job = await makeReviewJob(recipe.id);

    await expect(
      caller.recipes.discardReview({ jobId: job.id }),
    ).resolves.toEqual({
      ok: true,
    });

    const [deletedRecipe] = await db
      .select({ id: schema.recipes.id })
      .from(schema.recipes)
      .where(eq(schema.recipes.id, recipe.id));
    expect(deletedRecipe).toBeUndefined();
    const [savedJob] = await db
      .select({
        recipeId: schema.importJobs.recipeId,
        dismissedAt: schema.importJobs.dismissedAt,
      })
      .from(schema.importJobs)
      .where(eq(schema.importJobs.id, job.id));
    expect(savedJob?.recipeId).toBeNull();
    expect(savedJob?.dismissedAt).toBeInstanceOf(Date);
  });
});
