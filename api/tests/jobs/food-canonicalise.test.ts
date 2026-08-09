import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";

import * as schema from "../../src/db/schema/index.js";
import { useRollback, useTestDb, type Db } from "../harness/db.js";
import {
  FailClosedProvider,
  ReplayClient,
  type FixtureEntry,
} from "../helpers/ai-fixtures.js";

/**
 * breadcrumb-raz.21 acceptance, job side: food_canonicalise fixes the
 * provisional key of an inline-created food and merges on collision (T15.5
 * decision). MODEL_CHEAP is set for this file so modelFor('cheap') resolves;
 * the no-model guard is exercised via the explicit modelConfigured seam, and
 * LLM calls replay inline fixtures (never the wire — T13).
 *
 * Paths covered:
 *  - guard: no model -> food stays 'partial' untouched
 *  - deterministic re-check (a matching food appeared after create) -> merge,
 *    NO LLM call (FailClosedProvider proves it)
 *  - LLM key collides with an existing same-language food -> merge, loser's
 *    names demoted to aliases, ingredient lines repointed
 *  - LLM key is new -> key fixed, data_state partial -> missing
 *  - LLM confirms the provisional key IS canonical -> flag cleared
 *  - LLM output fails validation twice -> stays 'partial', no retry-throw
 */

useRollback();

let db: Db;
let makeFood: typeof import("../harness/factories.js")["makeFood"];
let makeRecipe: typeof import("../harness/factories.js")["makeRecipe"];
let makeUser: typeof import("../harness/factories.js")["makeUser"];
let canonicaliseFood: (typeof import("../../src/jobs/tasks/food-canonicalise.js"))["canonicaliseFood"];

const TWAROG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const TWAROZEK = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";

function chatFixture(content: string): FixtureEntry {
  return {
    kind: "chat",
    request: { model: "fixture", messages: [] },
    response: {
      content,
      model: "fixture",
      promptTokens: 1,
      completionTokens: 1,
    },
  };
}

const keyResponse = (canonicalKey: string) =>
  chatFixture(JSON.stringify({ canonicalKey }));

beforeAll(async () => {
  ({ db } = await useTestDb({
    env: { MODEL_CHEAP: "fixture-cheap-model" },
  }));
  // factories pull in config.ts — dynamic import after the harness set env.
  const factories = await import("../harness/factories.js");
  ({ makeFood, makeRecipe, makeUser } = factories);
  ({ canonicaliseFood } = await import(
    "../../src/jobs/tasks/food-canonicalise.js"
  ));
}, 180_000);

async function makePartialFood(overrides: Partial<typeof schema.foods.$inferInsert> = {}) {
  return makeFood(db, {
    canonicalKey: "twarozek",
    language: "pl",
    displayName: "twarożek",
    dataState: "partial",
    ...overrides,
  });
}

async function foodById(id: string) {
  const [row] = await db
    .select({
      canonicalKey: schema.foods.canonicalKey,
      dataState: schema.foods.dataState,
      displayName: schema.foods.displayName,
    })
    .from(schema.foods)
    .where(eq(schema.foods.id, id));
  return row;
}

describe("food_canonicalise", () => {
  it("guard: no model configured -> food stays 'partial' untouched", async () => {
    const food = await makePartialFood();
    await canonicaliseFood(food.id, { modelConfigured: false });
    expect(await foodById(food.id)).toMatchObject({
      canonicalKey: "twarozek",
      dataState: "partial",
    });
  });

  it("deterministic re-check: merges into a food created after the request, no LLM", async () => {
    // A appears AFTER the provisional row was created (with the alias that
    // matches B's display name). The job must prefer the deterministic hit
    // over the LLM — FailClosedProvider would throw on any chat call.
    await makeFood(db, {
      id: TWAROG,
      canonicalKey: "twarog",
      language: "pl",
      displayName: "twaróg",
      dataState: "complete",
    });
    await db.insert(schema.foodAliases).values({
      foodId: TWAROG,
      name: "twarozek",
      source: "user",
    });
    const loser = await makePartialFood({ id: TWAROZEK });
    const recipe = await makeRecipe(db);
    await db.insert(schema.ingredientLines).values({
      recipeId: recipe.id,
      position: 1,
      rawText: "twarożek",
      foodId: loser.id,
    });

    await canonicaliseFood(loser.id, {
      modelConfigured: true,
      provider: new FailClosedProvider(),
    });

    // Loser gone, line repointed, display name demoted to an alias.
    expect(await foodById(loser.id)).toBeUndefined();
    const [line] = await db
      .select({ foodId: schema.ingredientLines.foodId })
      .from(schema.ingredientLines)
      .where(eq(schema.ingredientLines.foodId, TWAROG));
    expect(line?.foodId).toBe(TWAROG);
    const aliases = await db
      .select({ name: schema.foodAliases.name })
      .from(schema.foodAliases)
      .where(eq(schema.foodAliases.foodId, TWAROG));
    expect(aliases.map((a) => a.name).sort()).toEqual(["twarozek", "twarożek"]);
  });

  it("LLM collision: resolves 'twarożek' -> 'twaróg' and merges into it", async () => {
    await makeFood(db, {
      id: TWAROG,
      canonicalKey: "twarog",
      language: "pl",
      displayName: "twaróg",
      dataState: "complete",
    });
    const loser = await makePartialFood({ id: TWAROZEK });

    await canonicaliseFood(loser.id, {
      modelConfigured: true,
      provider: new ReplayClient([keyResponse("twarog")]),
    });

    expect(await foodById(loser.id)).toBeUndefined();
    const winner = await foodById(TWAROG);
    expect(winner).toMatchObject({ displayName: "twaróg" });
    const aliases = await db
      .select({ name: schema.foodAliases.name, source: schema.foodAliases.source })
      .from(schema.foodAliases)
      .where(eq(schema.foodAliases.foodId, TWAROG));
    expect(aliases.map((a) => a.name).sort()).toEqual(["twarozek", "twarożek"]);
    for (const alias of aliases) expect(alias.source).toBe("merge");
  });

  it("LLM key is new: fixes the key and clears partial -> missing", async () => {
    const food = await makePartialFood();
    await canonicaliseFood(food.id, {
      modelConfigured: true,
      provider: new ReplayClient([keyResponse("twarog")]),
    });
    expect(await foodById(food.id)).toMatchObject({
      canonicalKey: "twarog",
      dataState: "missing",
      displayName: "twarożek",
    });
  });

  it("LLM confirms the provisional key IS canonical: flag cleared, key kept", async () => {
    const food = await makePartialFood();
    await canonicaliseFood(food.id, {
      modelConfigured: true,
      provider: new ReplayClient([keyResponse("twarozek")]),
    });
    expect(await foodById(food.id)).toMatchObject({
      canonicalKey: "twarozek",
      dataState: "missing",
    });
  });

  it("validation failure twice: stays 'partial', job completes without throwing", async () => {
    const food = await makePartialFood();
    await canonicaliseFood(food.id, {
      modelConfigured: true,
      provider: new ReplayClient([
        chatFixture("not json at all"),
        chatFixture("still not json"),
      ]),
    });
    expect(await foodById(food.id)).toMatchObject({
      canonicalKey: "twarozek",
      dataState: "partial",
    });
  });

  it("attributes the LLM call to the creating user and job", async () => {
    // The task's callStructured must carry userId + jobId so the spend
    // counts toward the creating user's budget and is traceable in
    // ai_usage (review finding raz.21 #4).
    const creator = await makeUser(db);
    const food = await makePartialFood();
    await canonicaliseFood(food.id, {
      modelConfigured: true,
      userId: creator.id,
      jobId: "42", // graphile-worker job id, a bigint as text
      provider: new ReplayClient([keyResponse("twarog")]),
    });
    const usage = await db
      .select({ userId: schema.aiUsage.userId, jobId: schema.aiUsage.jobId })
      .from(schema.aiUsage);
    expect(usage).toContainEqual({ userId: creator.id, jobId: "42" });
  });

  it("deleted while queued: no-op", async () => {
    const food = await makePartialFood();
    await db.delete(schema.foods).where(eq(schema.foods.id, food.id));
    await canonicaliseFood(food.id, {
      modelConfigured: true,
      provider: new FailClosedProvider(),
    });
    expect(await foodById(food.id)).toBeUndefined();
  });
});
