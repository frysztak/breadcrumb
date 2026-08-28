import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import * as schema from "../../src/db/schema/index.js";
import { useRollback, useTestDb, type Db } from "../harness/db.js";
import {
  installGraphileWorkerSchema,
  registerImportTasks,
} from "../harness/queue.js";

useRollback();

type CallAs = (typeof import("../harness/caller.js"))["callAs"];

let db: Db;
let caller: ReturnType<CallAs>;
let user: NonNullable<import("../../src/context.js").Context["user"]>;
let makeFood: (typeof import("../harness/factories.js"))["makeFood"];
let makeRecipe: (typeof import("../harness/factories.js"))["makeRecipe"];
let makeUser: (typeof import("../harness/factories.js"))["makeUser"];

const TWAROG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const TWAROZEK = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
const CEBULA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3";
const POMIDOR = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4";

beforeAll(async () => {
  ({ db } = await useTestDb({ env: { MODEL_CHEAP: "fixture-cheap-model" } }));
  await installGraphileWorkerSchema();
  await registerImportTasks();
  const { callAs } = await import("../harness/caller.js");
  ({ makeFood, makeRecipe, makeUser } =
    await import("../harness/factories.js"));
  user = await makeUser(db, { uiLanguage: "pl" });
  caller = callAs(user, db);
}, 180_000);

async function seedFoods() {
  await db.insert(schema.foods).values([
    {
      id: TWAROG,
      canonicalKey: "twarog",
      language: "pl",
      displayName: "twaróg",
      dataState: "complete",
    },
    {
      id: TWAROZEK,
      canonicalKey: "twarozek",
      language: "pl",
      displayName: "twarożek",
      dataState: "complete",
    },
    {
      id: CEBULA,
      canonicalKey: "cebula",
      language: "pl",
      displayName: "cebula",
      dataState: "missing",
    },
    {
      id: POMIDOR,
      canonicalKey: "pomidor",
      language: "pl",
      displayName: "pomidor",
      dataState: "complete",
    },
  ]);
}

const sorted = (items: string[]) => [...items].sort();

describe("foods router contracts", () => {
  it("search ranks normalized prefixes, excludes noise, and includes usage", async () => {
    await seedFoods();
    const recipe = await makeRecipe(db);
    await db.insert(schema.ingredientLines).values([
      { recipeId: recipe.id, position: 1, rawText: "twaróg", foodId: TWAROG },
      { recipeId: recipe.id, position: 2, rawText: "twaróg", foodId: TWAROG },
    ]);

    const exact = await caller.foods.search({ q: "twarog" });
    expect(exact.items[0]).toMatchObject({
      id: TWAROG,
      displayName: "twaróg",
      // Two lines in the SAME recipe: the count is distinct RECIPES, so the
      // picker's "used N×" matches foods.usage's deduped list.
      usageCount: 1,
    });
    expect(exact.items.map((item) => item.id)).toContain(TWAROZEK);
    expect(exact.items.map((item) => item.id)).not.toContain(CEBULA);
    expect(exact.items.find((item) => item.id === TWAROZEK)?.usageCount).toBe(
      0,
    );

    const prefix = await caller.foods.search({ q: "twa" });
    expect(sorted(prefix.items.map((item) => item.id))).toEqual(
      sorted([TWAROG, TWAROZEK]),
    );
    expect((await caller.foods.search({ q: "@@@ ###" })).items).toEqual([]);
  });

  it("create reuses an alias hit without inserting a food", async () => {
    await db.insert(schema.foods).values({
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
    const before = await db.select({ id: schema.foods.id }).from(schema.foods);
    const result = await caller.foods.create({
      displayName: "twarożek",
      language: "pl",
    });
    expect(result).toMatchObject({ created: false, food: { id: TWAROG } });
    expect(
      await db.select({ id: schema.foods.id }).from(schema.foods),
    ).toHaveLength(before.length);
  });

  it("force-create bypasses matching and canonicalisation", async () => {
    await db.insert(schema.foods).values({
      canonicalKey: "maka",
      language: "pl",
      displayName: "mąka",
      dataState: "missing",
    });

    const result = await caller.foods.create({
      displayName: "mąka jakaś",
      language: "pl",
      forceCreate: true,
    });
    expect(result).toMatchObject({
      created: true,
      food: {
        displayName: "mąka jakaś",
        dataState: "missing",
        language: "pl",
      },
    });

    const jobs = await db.execute(sql`
      select j.key
      from graphile_worker._private_jobs j
      join graphile_worker._private_tasks t on t.id = j.task_id
      where t.identifier = 'food_canonicalise'
        and j.key = ${`food_canonicalise:${result.food.id}`}
    `);
    expect(jobs.rows).toEqual([]);
    const duplicate = await caller.foods.create({
      displayName: "mąka",
      language: "pl",
      forceCreate: true,
    });
    expect(duplicate).toMatchObject({
      created: false,
      food: {
        displayName: "mąka",
        language: "pl",
      },
    });
    expect(
      await db
        .select({ id: schema.foods.id })
        .from(schema.foods)
        .where(eq(schema.foods.canonicalKey, "maka")),
    ).toHaveLength(1);
  });

  it("create persists and queues one provisional food with caller defaults", async () => {
    await db.insert(schema.foods).values({
      id: TWAROG,
      canonicalKey: "twarog",
      language: "pl",
      displayName: "twaróg",
      dataState: "complete",
    });
    const result = await caller.foods.create({ displayName: "twarożek" });
    expect(result).toMatchObject({
      created: true,
      food: { dataState: "partial", language: "pl" },
    });
    const [stored] = await db
      .select()
      .from(schema.foods)
      .where(eq(schema.foods.id, result.food.id));
    expect(stored).toMatchObject({
      canonicalKey: "twarozek",
      displayName: "twarożek",
      language: "pl",
    });
    const jobs = await db.execute(sql`
      select j.key, j.payload
      from graphile_worker._private_jobs j
      join graphile_worker._private_tasks t on t.id = j.task_id
      where t.identifier = 'food_canonicalise'
        and j.key = ${`food_canonicalise:${result.food.id}`}
    `);
    expect(jobs.rows).toEqual([
      {
        key: `food_canonicalise:${result.food.id}`,
        payload: { foodId: result.food.id, userId: user.id },
      },
    ]);
    await expect(
      caller.foods.create({ displayName: "!!!" }),
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
  });

  it("list composes facets and keyset pagination without gaps", async () => {
    const completeUsed = await makeFood(db, {
      language: "pl",
      displayName: "twaróg",
      dataState: "complete",
    });
    const partial = await makeFood(db, { dataState: "partial" });
    const missing = await makeFood(db, { dataState: "missing" });
    const completeUnused = await makeFood(db, { dataState: "complete" });
    await db.insert(schema.foodNutrition).values([
      { foodId: completeUsed.id, source: "test", per100: "100" },
      { foodId: missing.id, source: "test", per100: "100" },
    ]);
    const recipe = await makeRecipe(db);
    await db.insert(schema.ingredientLines).values({
      recipeId: recipe.id,
      position: 1,
      rawText: "twaróg",
      foodId: completeUsed.id,
    });
    // A second line for the same food in the SAME recipe must NOT bump the
    // usage count — it counts distinct recipes (raz.26 review finding).
    await db.insert(schema.ingredientLines).values({
      recipeId: recipe.id,
      position: 2,
      rawText: "more twaróg",
      foodId: completeUsed.id,
    });

    const ids = async (input: Parameters<typeof caller.foods.list>[0]) =>
      (await caller.foods.list(input)).items.map((item) => item.id);
    expect(sorted(await ids({ state: "complete" }))).toEqual(
      sorted([completeUsed.id, completeUnused.id]),
    );
    expect(sorted(await ids({ hasNutrition: true }))).toEqual(
      sorted([completeUsed.id, missing.id]),
    );
    expect(sorted(await ids({ unused: true, state: "complete" }))).toEqual([
      completeUnused.id,
    ]);
    expect(await ids({ q: "twar" })).toEqual([completeUsed.id]);

    // The DB screen's nutrition column (raz.26): the facet's boolean is in
    // the list payload, not just the filter.
    const nutritionById = new Map(
      (await caller.foods.list({})).items.map((item) => [
        item.id,
        item.hasNutrition,
      ]),
    );
    expect(nutritionById.get(completeUsed.id)).toBe(true);
    expect(nutritionById.get(partial.id)).toBe(false);

    // Distinct-recipe usage count: two lines, one recipe -> 1.
    const listed = (await caller.foods.list({})).items.find(
      (item) => item.id === completeUsed.id,
    );
    expect(listed?.usageCount).toBe(1);

    await db.insert(schema.foods).values(
      Array.from({ length: 21 }, (_, index) => ({
        canonicalKey: `page-${index}-${crypto.randomUUID()}`,
        language: "pl",
        displayName: `page food ${index}`,
        dataState: "missing" as const,
      })),
    );
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await caller.foods.list({ limit: 10, cursor });
      seen.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
    expect(seen).toHaveLength(25);
    expect(new Set(seen).size).toBe(25);
    expect(partial.id).toBeTypeOf("string");
  });

  it("byId and update round-trip aliases, usage, and canonical rename history", async () => {
    await db.insert(schema.foods).values({
      id: TWAROG,
      canonicalKey: "twarog",
      language: "pl",
      displayName: "twaróg",
      dataState: "complete",
    });
    await db.insert(schema.foodAliases).values({
      foodId: TWAROG,
      name: "ser bialy",
      source: "user",
    });
    const recipe = await makeRecipe(db);
    await db.insert(schema.ingredientLines).values({
      recipeId: recipe.id,
      position: 1,
      rawText: "twaróg",
      foodId: TWAROG,
    });
    expect(await caller.foods.byId({ id: TWAROG })).toMatchObject({
      displayName: "twaróg",
      aliases: ["ser bialy"],
      usageCount: 1,
    });

    const updated = await caller.foods.update({
      id: TWAROG,
      displayName: "biały ser",
    });
    expect(updated.food.displayName).toBe("biały ser");
    const [stored] = await db
      .select({ canonicalKey: schema.foods.canonicalKey })
      .from(schema.foods)
      .where(eq(schema.foods.id, TWAROG));
    expect(stored.canonicalKey).toBe("bialy ser");
    const aliases = await db
      .select({ name: schema.foodAliases.name })
      .from(schema.foodAliases)
      .where(eq(schema.foodAliases.foodId, TWAROG));
    expect(aliases.map((alias) => alias.name)).toContain("twarog");
  });

  it("usage paginates distinct recipes even when one recipe has repeated lines", async () => {
    await db.insert(schema.foods).values({
      id: TWAROG,
      canonicalKey: "twarog",
      language: "pl",
      displayName: "twaróg",
    });
    const first = await makeRecipe(db, { title: "Sernik" });
    const second = await makeRecipe(db, { title: "Pierogi" });
    await db.insert(schema.ingredientLines).values([
      { recipeId: first.id, position: 1, rawText: "twaróg", foodId: TWAROG },
      { recipeId: first.id, position: 2, rawText: "twaróg", foodId: TWAROG },
      { recipeId: second.id, position: 1, rawText: "twaróg", foodId: TWAROG },
    ]);
    const page1 = await caller.foods.usage({ id: TWAROG, limit: 1 });
    const page2 = await caller.foods.usage({
      id: TWAROG,
      limit: 1,
      cursor: page1.nextCursor!,
    });
    expect(
      sorted([...page1.items, ...page2.items].map((item) => item.title)),
    ).toEqual(["Pierogi", "Sernik"]);
    expect(page2.nextCursor).toBeNull();
  });
});

describe("food delete contracts", () => {
  let adminCaller: ReturnType<CallAs>;

  beforeEach(async () => {
    const { callAs } = await import("../harness/caller.js");
    adminCaller = callAs(await makeUser(db, { role: "admin" }), db);
  });

  it("allows admins to delete unused foods and refuses used foods", async () => {
    const unused = await makeFood(db, { displayName: "unused food" });
    const used = await makeFood(db, { displayName: "used food" });
    const recipe = await makeRecipe(db);
    await db.insert(schema.ingredientLines).values({
      recipeId: recipe.id,
      position: 1,
      rawText: "used food",
      foodId: used.id,
    });

    await expect(caller.foods.delete({ id: unused.id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(
      adminCaller.foods.delete({ id: used.id }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(
      await db.select({ id: schema.foods.id }).from(schema.foods),
    ).toHaveLength(2);

    await expect(adminCaller.foods.delete({ id: unused.id })).resolves.toEqual({
      ok: true,
    });
    expect(
      await db
        .select({ id: schema.foods.id })
        .from(schema.foods)
        .where(eq(schema.foods.id, unused.id)),
    ).toEqual([]);
  });
});

describe("food merge contracts", () => {
  let adminCaller: ReturnType<CallAs>;

  beforeEach(async () => {
    const { callAs } = await import("../harness/caller.js");
    adminCaller = callAs(await makeUser(db, { role: "admin" }), db);
  });

  async function seedPair(winnerLanguage = "pl", loserLanguage = "pl") {
    await db.insert(schema.foods).values([
      {
        id: TWAROG,
        canonicalKey: "twarog",
        language: winnerLanguage,
        displayName: "twaróg",
        dataState: "complete",
      },
      {
        id: TWAROZEK,
        canonicalKey: "twarozek",
        language: loserLanguage,
        displayName: "twarożek",
        dataState: "complete",
      },
    ]);
  }

  it("enforces authentication, admin role, language, and distinct ids", async () => {
    const { callAs } = await import("../harness/caller.js");
    const anonymous = callAs(null, db);
    await expect(anonymous.foods.search({ q: "food" })).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    await seedPair();
    await expect(
      caller.foods.merge({ id: TWAROZEK, intoFoodId: TWAROG }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      adminCaller.foods.merge({ id: TWAROG, intoFoodId: TWAROG }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await db
      .update(schema.foods)
      .set({ language: "en" })
      .where(eq(schema.foods.id, TWAROG));
    await expect(
      adminCaller.foods.merge({ id: TWAROZEK, intoFoodId: TWAROG }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("atomically repoints usage, preserves names, and resolves stale ids", async () => {
    await seedPair();
    await db.insert(schema.foodAliases).values({
      foodId: TWAROZEK,
      name: "serek",
      source: "llm",
    });
    const recipe = await makeRecipe(db);
    await db.insert(schema.ingredientLines).values([
      {
        recipeId: recipe.id,
        position: 1,
        rawText: "twarożek",
        foodId: TWAROZEK,
      },
      { recipeId: recipe.id, position: 2, rawText: "twaróg", foodId: TWAROG },
    ]);
    const merged = await adminCaller.foods.merge({
      id: TWAROZEK,
      intoFoodId: TWAROG,
    });
    expect(merged).toMatchObject({
      id: TWAROG,
      displayName: "twaróg",
      // Both repointed lines live in the SAME recipe -> one distinct recipe.
      usageCount: 1,
    });
    expect(sorted(merged.aliases)).toEqual(["serek", "twarozek", "twarożek"]);
    expect(
      await db.select().from(schema.foods).where(eq(schema.foods.id, TWAROZEK)),
    ).toEqual([]);
    const lines = await db
      .select({ foodId: schema.ingredientLines.foodId })
      .from(schema.ingredientLines);
    expect(lines.every((line) => line.foodId === TWAROG)).toBe(true);
    expect((await caller.foods.byId({ id: TWAROZEK })).id).toBe(TWAROG);
  });

  it("previews the exact blast radius without mutating", async () => {
    await seedPair();
    await db.insert(schema.foodAliases).values([
      { foodId: TWAROZEK, name: "serek", source: "llm" },
      { foodId: TWAROG, name: "Twarozek", source: "user" },
    ]);
    const recipe = await makeRecipe(db);
    await db.insert(schema.ingredientLines).values({
      recipeId: recipe.id,
      position: 1,
      rawText: "twarożek",
      foodId: TWAROZEK,
    });
    const preview = await adminCaller.foods.mergePreview({
      id: TWAROZEK,
      intoFoodId: TWAROG,
    });
    expect(preview).toMatchObject({
      winner: { id: TWAROG },
      loser: { id: TWAROZEK },
      affectedLines: 1,
      aliasesToCreate: ["serek", "twarożek"],
    });
    expect(await db.select().from(schema.foods)).toHaveLength(2);
    expect(await db.select().from(schema.foodRedirects)).toHaveLength(0);
  });

  it("repoints earlier redirects during a chained merge", async () => {
    const provisional = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5";
    await seedPair();
    await db.insert(schema.foodRedirects).values({
      foodId: provisional,
      mergedInto: TWAROZEK,
    });
    await adminCaller.foods.merge({ id: TWAROZEK, intoFoodId: TWAROG });
    expect((await caller.foods.byId({ id: provisional })).id).toBe(TWAROG);
  });

  it("rolls back every merge write after an injected alias failure", async () => {
    await seedPair();
    const recipe = await makeRecipe(db);
    await db.insert(schema.ingredientLines).values({
      recipeId: recipe.id,
      position: 1,
      rawText: "twarożek",
      foodId: TWAROZEK,
    });
    const { mergeFood } = await import("../../src/domain/foods/merge.js");
    await expect(
      db.transaction(async (tx) => {
        const failing = new Proxy(tx, {
          get(target, property, receiver) {
            if (property === "insert") {
              return (table: unknown) => {
                if (table === schema.foodAliases)
                  throw new Error("alias failure");
                return (target as unknown as Db).insert(table as never);
              };
            }
            return Reflect.get(target, property, receiver);
          },
        }) as unknown as Db;
        await mergeFood({ loserId: TWAROZEK, winnerId: TWAROG, tx: failing });
      }),
    ).rejects.toThrow("alias failure");
    expect(await db.select().from(schema.foods)).toHaveLength(2);
    const [line] = await db
      .select({ foodId: schema.ingredientLines.foodId })
      .from(schema.ingredientLines);
    expect(line.foodId).toBe(TWAROZEK);
    expect(await db.select().from(schema.foodRedirects)).toEqual([]);
  });
});
