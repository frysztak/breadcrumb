import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { TRPCError } from "@trpc/server";

import * as schema from "../../src/db/schema/index.js";
import { useRollback, useTestDb, type Db } from "../harness/db.js";

/**
 * breadcrumb-raz.21 acceptance, router side. All foods procedures are
 * protected; the picker (search + create) and the DB screen (list, byId,
 * update, usage) are exercised through the in-process tRPC caller (raz.27
 * helper) against the shared harness container.
 *
 * MODEL_CHEAP is set for this file so foods.create enqueues the
 * food_canonicalise job (the enqueue is gated on config); the job-runner
 * side lives in tests/jobs/food-canonicalise.test.ts.
 *
 * Acceptance coverage here:
 *  - creating "twarożek" when "twaróg" exists with that alias returns the
 *    EXISTING food, no new row (alias layer of the deterministic cascade)
 *  - create with no deterministic match -> data_state='partial' + a queued
 *    food_canonicalise job (T15.5 middle option)
 *  - list facets (unused, data_state, has-nutrition) filter correctly and
 *    paginate stably across a frozen-time corpus
 *  - search returns usage counts per row (screen 3e "used N×"), no second
 *    round-trip; the 50ms/5k-food benchmark is foods.benchmark.test.ts
 */

useRollback();

type CallAs = (typeof import("../harness/caller.js"))["callAs"];

let db: Db;
let caller: ReturnType<CallAs>;
let user: NonNullable<import("../../src/context.js").Context["user"]>;
let makeFood: (typeof import("../harness/factories.js"))["makeFood"];
let makeRecipe: (typeof import("../harness/factories.js"))["makeRecipe"];
let makeUser: (typeof import("../harness/factories.js"))["makeUser"];
let canonicaliseJobCount: () => Promise<number>;

const TWAROG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const TWAROZEK = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
const CEBULA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3";
const POMIDOR = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4";

beforeAll(async () => {
  // MODEL_CHEAP before config.ts loads (harness contract); the router and
  // task modules are imported after boot so they see it. callAs/factories
  // pull in config.ts via appRouter, so they must be dynamic imports too
  // (harness.test.ts documents this).
  ({ db } = await useTestDb({
    env: { MODEL_CHEAP: "fixture-cheap-model" },
  }));
  // graphile_worker schema: the harness installs only drizzle migrations.
  // The project's runMigrations() can't run here — it holds the ONLY pool
  // connection (DATABASE_POOL_MAX=1) for its advisory lock, so
  // graphileWorkerMigrate's own pool.connect() deadlocks. Use a private
  // throwaway pool instead (idempotent).
  const { Pool } = await import("pg");
  const { runMigrations: graphileWorkerMigrate } =
    await import("graphile-worker");
  const migratorPool = new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 2,
  });
  await graphileWorkerMigrate({ pgPool: migratorPool });
  await migratorPool.end();
  const { callAs } = await import("../harness/caller.js");
  const factories = await import("../harness/factories.js");
  ({ makeFood, makeRecipe, makeUser } = factories);
  user = await makeUser(db, { uiLanguage: "pl" });
  caller = callAs(user, db);
  canonicaliseJobCount = async () => {
    const rows = await db.execute(sql`
      select count(*)::int as n from graphile_worker.jobs
      where task_identifier = 'food_canonicalise'
    `);
    return (rows.rows[0] as { n: number }).n;
  };
}, 180_000);

async function seedFoods(): Promise<void> {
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

describe("foods.search (picker)", () => {
  it("ranks by similarity and excludes below-floor noise", async () => {
    await seedFoods();
    const { items } = await caller.foods.search({ q: "twarog" });
    expect(items.length).toBeGreaterThanOrEqual(2);
    // Exact-name hit scores 1.0 and ranks first; the diminutive variant is
    // close but below 1.0; unrelated foods are below the floor entirely.
    expect(items[0]).toMatchObject({ id: TWAROG, displayName: "twaróg" });
    const ids = items.map((i) => i.id);
    expect(ids).toContain(TWAROZEK);
    expect(ids).not.toContain(CEBULA);
    expect(ids).not.toContain(POMIDOR);
  });

  it("returns a 3-character prefix match set (picker as-you-type)", async () => {
    await seedFoods();
    const { items } = await caller.foods.search({ q: "twa" });
    const ids = items.map((i) => i.id).sort();
    expect(ids).toEqual([TWAROG, TWAROZEK].sort());
  });

  it("returns the usage count per row, not a second round-trip", async () => {
    await seedFoods();
    const recipe = await makeRecipe(db);
    await db.insert(schema.ingredientLines).values([
      { recipeId: recipe.id, position: 1, rawText: "twaróg", foodId: TWAROG },
      { recipeId: recipe.id, position: 2, rawText: "twaróg", foodId: TWAROG },
    ]);
    const { items } = await caller.foods.search({ q: "twarog" });
    const twarog = items.find((i) => i.id === TWAROG);
    expect(twarog?.usageCount).toBe(2);
    // Every hit carries its count — zero for unused foods, never absent.
    for (const item of items) {
      expect(item.usageCount).toBeTypeOf("number");
    }
    const twarozek = items.find((i) => i.id === TWAROZEK);
    expect(twarozek?.usageCount).toBe(0);
  });

  it("returns no items for a query that normalises to nothing", async () => {
    const { items } = await caller.foods.search({ q: "@@@ ###" });
    expect(items).toEqual([]);
  });

  it("respects the limit", async () => {
    await seedFoods();
    const { items } = await caller.foods.search({ q: "a", limit: 2 });
    expect(items.length).toBeLessThanOrEqual(2);
  });
});

describe("foods.create (inline creation, T8/T15.5)", () => {
  it("returns the EXISTING food when an alias matches — no new row", async () => {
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

    expect(result.created).toBe(false);
    expect(result.food.id).toBe(TWAROG);
    const after = await db.select({ id: schema.foods.id }).from(schema.foods);
    expect(after.length).toBe(before.length);
  });

  it("returns the EXISTING food on an exact canonical-key match", async () => {
    await db.insert(schema.foods).values({
      id: TWAROG,
      canonicalKey: "twarog",
      language: "pl",
      displayName: "twaróg",
      dataState: "complete",
    });
    const result = await caller.foods.create({
      displayName: "twaróg",
      language: "pl",
    });
    expect(result.created).toBe(false);
    expect(result.food.id).toBe(TWAROG);
  });

  it("creates a provisional row + queues food_canonicalise when deterministic layers miss", async () => {
    // twaróg exists but WITHOUT the twarozek alias — trigram similarity
    // (~0.55) is below the 0.85 accept threshold, so this must NOT match.
    await db.insert(schema.foods).values({
      id: TWAROG,
      canonicalKey: "twarog",
      language: "pl",
      displayName: "twaróg",
      dataState: "complete",
    });

    const jobsBefore = await canonicaliseJobCount();
    const result = await caller.foods.create({
      displayName: "twarożek",
      language: "pl",
    });

    expect(result.created).toBe(true);
    expect(result.food.id).not.toBe(TWAROG);
    expect(result.food.dataState).toBe("partial");

    const [row] = await db
      .select({
        canonicalKey: schema.foods.canonicalKey,
        dataState: schema.foods.dataState,
        displayName: schema.foods.displayName,
      })
      .from(schema.foods)
      .where(eq(schema.foods.id, result.food.id));
    expect(row).toMatchObject({
      canonicalKey: "twarozek", // provisional key = normalised display name
      dataState: "partial",
      displayName: "twarożek",
    });

    // Exactly one queued job for this food, deduped by job_key (stored in
    // the `key` column — graphile-worker 0.17 renamed job_key; the payload
    // lives in _private_jobs, the public jobs table is a view over it).
    const jobs = await db.execute(sql`
      select task_identifier, key from graphile_worker.jobs
      where task_identifier = 'food_canonicalise' and key = ${`food_canonicalise:${result.food.id}`}
    `);
    expect(jobs.rows).toEqual([
      {
        task_identifier: "food_canonicalise",
        key: `food_canonicalise:${result.food.id}`,
      },
    ]);
    const [job] = await db
      .select({ payload: sql`payload` })
      .from(sql`graphile_worker._private_jobs`)
      .where(sql`key = ${`food_canonicalise:${result.food.id}`}`);
    // The payload carries the creating user for budget attribution (raz.21 #4).
    expect(job?.payload).toEqual({ foodId: result.food.id, userId: user.id });
    expect(await canonicaliseJobCount()).toBe(jobsBefore + 1);
  });

  it("defaults the language to the caller's ui_language", async () => {
    const result = await caller.foods.create({ displayName: "pomidor" });
    expect(result.created).toBe(true);
    const [row] = await db
      .select({ language: schema.foods.language })
      .from(schema.foods)
      .where(eq(schema.foods.id, result.food.id));
    expect(row?.language).toBe("pl");
  });

  it("rejects a display name that normalises to nothing", async () => {
    await expect(
      caller.foods.create({ displayName: "!!!", language: "pl" }),
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
  });
});

describe("foods.list (database screen)", () => {
  it("facets filter correctly", async () => {
    const f1 = await makeFood(db, {
      canonicalKey: "twarog",
      language: "pl",
      displayName: "twaróg",
      dataState: "complete",
    });
    const f2 = await makeFood(db, {
      canonicalKey: "ser",
      language: "pl",
      displayName: "ser",
      dataState: "partial",
    });
    const f3 = await makeFood(db, {
      canonicalKey: "mleko",
      language: "pl",
      displayName: "mleko",
      dataState: "missing",
    });
    const f4 = await makeFood(db, {
      canonicalKey: "maslo",
      language: "pl",
      displayName: "masło",
      dataState: "complete",
    });
    // f1: nutrition + used. f3: nutrition, unused.
    await db.insert(schema.foodNutrition).values([
      { foodId: f1.id, source: "off", per100: "100" },
      { foodId: f3.id, source: "off", per100: "100" },
    ]);
    const recipe = await makeRecipe(db);
    await db.insert(schema.ingredientLines).values({
      recipeId: recipe.id,
      position: 1,
      rawText: "twaróg",
      foodId: f1.id,
    });

    const ids = async (args: Record<string, unknown>) =>
      (await caller.foods.list(args)).items.map((i) => i.id);
    const set = (xs: string[]) => [...xs].sort();

    expect(set(await ids({}))).toEqual(set([f1.id, f2.id, f3.id, f4.id]));
    expect(set(await ids({ state: "complete" }))).toEqual(set([f1.id, f4.id]));
    expect(set(await ids({ hasNutrition: true }))).toEqual(set([f1.id, f3.id]));
    expect(set(await ids({ hasNutrition: false }))).toEqual(
      set([f2.id, f4.id]),
    );
    expect(set(await ids({ unused: true }))).toEqual(
      set([f2.id, f3.id, f4.id]),
    );
    expect(set(await ids({ unused: false }))).toEqual(set([f1.id]));
    expect(set(await ids({ q: "twar" }))).toEqual(set([f1.id]));
    // Combined facets.
    expect(set(await ids({ unused: true, state: "complete" }))).toEqual(
      set([f4.id]),
    );
  });

  it("paginates stably across a frozen-time corpus (no dupes, no gaps)", async () => {
    const N = 30;
    await db.insert(schema.foods).values(
      Array.from({ length: N }, (_, i) => ({
        canonicalKey: `food-${i}`,
        language: "pl",
        displayName: `food ${i}`,
        dataState: "missing" as const,
      })),
    );

    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page = await caller.foods.list({
        limit: 10,
        cursor: cursor ?? undefined,
      });
      for (const item of page.items) seen.push(item.id);
      cursor = page.nextCursor;
      pages += 1;
      expect(pages).toBeLessThanOrEqual(4);
    } while (cursor !== null);

    expect(pages).toBe(3);
    expect(seen.length).toBe(N);
    expect(new Set(seen).size).toBe(N); // no duplicates across pages
  });
});

describe("foods.byId / foods.update / foods.usage", () => {
  it("byId returns aliases, usage count and data_state", async () => {
    await db.insert(schema.foods).values({
      id: TWAROG,
      canonicalKey: "twarog",
      language: "pl",
      displayName: "twaróg",
      dataState: "complete",
    });
    await db.insert(schema.foodAliases).values([
      { foodId: TWAROG, name: "twarozek", source: "user" },
      { foodId: TWAROG, name: "ser bialy", source: "llm" },
    ]);
    const recipe = await makeRecipe(db);
    await db.insert(schema.ingredientLines).values({
      recipeId: recipe.id,
      position: 1,
      rawText: "twaróg",
      foodId: TWAROG,
    });

    const food = await caller.foods.byId({ id: TWAROG });
    expect(food).toMatchObject({
      id: TWAROG,
      displayName: "twaróg",
      language: "pl",
      dataState: "complete",
      usageCount: 1,
    });
    expect(food.aliases).toEqual(["ser bialy", "twarozek"]);
    // The canonical key is a match target only — never sent to the client.
    expect(food).not.toHaveProperty("canonicalKey");
  });

  it("byId throws NOT_FOUND for an unknown food", async () => {
    await expect(caller.foods.byId({ id: TWAROG })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("byId follows a merge redirect so stale ids keep resolving", async () => {
    // The flagship create path: the client holds the provisional id, the
    // job merges it into the winner seconds later (review finding raz.21
    // #5). byId must resolve the stale id to the winner.
    await db.insert(schema.foods).values({
      id: TWAROG,
      canonicalKey: "twarog",
      language: "pl",
      displayName: "twaróg",
      dataState: "complete",
    });
    await db.insert(schema.foods).values({
      id: TWAROZEK,
      canonicalKey: "twarozek",
      language: "pl",
      displayName: "twarożek",
      dataState: "partial",
    });
    await db.insert(schema.foodAliases).values({
      foodId: TWAROG,
      name: "twarozek",
      source: "merge",
    });
    const { mergeFood } = await import("../../src/domain/foods/merge.js");
    await mergeFood({ loserId: TWAROZEK, winnerId: TWAROG, tx: db });

    // The loser is gone, its redirect points at the winner.
    const [loserRow] = await db
      .select({ id: schema.foods.id })
      .from(schema.foods)
      .where(eq(schema.foods.id, TWAROZEK));
    expect(loserRow).toBeUndefined();
    const [redirect] = await db
      .select({ mergedInto: schema.foodRedirects.mergedInto })
      .from(schema.foodRedirects)
      .where(eq(schema.foodRedirects.foodId, TWAROZEK));
    expect(redirect?.mergedInto).toBe(TWAROG);

    // The stale id resolves to the winner, aliases and all.
    const resolved = await caller.foods.byId({ id: TWAROZEK });
    expect(resolved.id).toBe(TWAROG);
    expect(resolved.displayName).toBe("twaróg");
    expect(resolved.aliases).toContain("twarozek");
  });

  it("update renames, re-keys, and demotes the old key to an alias", async () => {
    await db.insert(schema.foods).values({
      id: TWAROG,
      canonicalKey: "twarog",
      language: "pl",
      displayName: "twaróg",
      dataState: "complete",
    });
    const { food } = await caller.foods.update({
      id: TWAROG,
      displayName: "twarożek",
    });
    expect(food).toMatchObject({
      displayName: "twarożek",
      dataState: "complete",
    });
    const [row] = await db
      .select({ canonicalKey: schema.foods.canonicalKey })
      .from(schema.foods)
      .where(eq(schema.foods.id, TWAROG));
    expect(row?.canonicalKey).toBe("twarozek");
    // Old key demoted so previously-matched names keep resolving.
    const aliases = await db
      .select({
        name: schema.foodAliases.name,
        source: schema.foodAliases.source,
      })
      .from(schema.foodAliases)
      .where(eq(schema.foodAliases.foodId, TWAROG));
    expect(aliases).toContainEqual({ name: "twarog", source: "user" });
  });

  it("update rejects a rename that collides with another food's key", async () => {
    await db.insert(schema.foods).values([
      {
        id: TWAROG,
        canonicalKey: "twarog",
        language: "pl",
        displayName: "twaróg",
        dataState: "complete",
      },
      {
        id: POMIDOR,
        canonicalKey: "pomidor",
        language: "pl",
        displayName: "pomidor",
        dataState: "missing",
      },
    ]);
    await expect(
      caller.foods.update({ id: POMIDOR, displayName: "twaróg" }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
    });
  });

  it("usage lists referencing recipes, cursor-paginated", async () => {
    await db.insert(schema.foods).values({
      id: TWAROG,
      canonicalKey: "twarog",
      language: "pl",
      displayName: "twaróg",
      dataState: "complete",
    });
    const r1 = await makeRecipe(db, { title: "Sernik" });
    const r2 = await makeRecipe(db, { title: "Pierogi" });
    await db.insert(schema.ingredientLines).values([
      { recipeId: r1.id, position: 1, rawText: "twaróg", foodId: TWAROG },
      { recipeId: r2.id, position: 1, rawText: "twaróg", foodId: TWAROG },
    ]);

    const page1 = await caller.foods.usage({ id: TWAROG, limit: 1 });
    expect(page1.items.length).toBe(1);
    expect(page1.nextCursor).not.toBeNull();
    const page2 = await caller.foods.usage({
      id: TWAROG,
      limit: 1,
      cursor: page1.nextCursor!,
    });
    expect(page2.items.length).toBe(1);
    expect(page2.nextCursor).toBeNull();
    const titles = [...page1.items, ...page2.items].map((i) => i.title).sort();
    expect(titles).toEqual(["Pierogi", "Sernik"]);
  });

  it("usage lists a recipe ONCE even when it references the food twice", async () => {
    // "2 eggs" for the batter, "1 egg" for the wash — two lines, one
    // recipe. The join-based query returned the recipe twice and counted
    // both copies against limit+1 (review finding raz.21 #1).
    await db.insert(schema.foods).values({
      id: TWAROG,
      canonicalKey: "twarog",
      language: "pl",
      displayName: "twaróg",
      dataState: "complete",
    });
    const r1 = await makeRecipe(db, { title: "Sernik" });
    const r2 = await makeRecipe(db, { title: "Pierogi" });
    await db.insert(schema.ingredientLines).values([
      { recipeId: r1.id, position: 1, rawText: "twaróg", foodId: TWAROG },
      { recipeId: r1.id, position: 2, rawText: "twaróg", foodId: TWAROG },
      { recipeId: r2.id, position: 1, rawText: "twaróg", foodId: TWAROG },
    ]);

    // limit 2 with THREE lines but only TWO recipes: the duplicate must not
    // consume a page slot or mint a bogus nextCursor.
    const page1 = await caller.foods.usage({ id: TWAROG, limit: 2 });
    const ids = page1.items.map((i) => i.id);
    expect([...ids].sort()).toEqual([r1.id, r2.id].sort());
    expect(new Set(ids).size).toBe(2);
    expect(page1.nextCursor).toBeNull();
  });

  it("usage throws NOT_FOUND for an unknown food", async () => {
    await expect(caller.foods.usage({ id: TWAROG })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
});

describe("foods.merge / foods.mergePreview (T8, admin-only, raz.22)", () => {
  let adminCaller: ReturnType<CallAs>;

  // Per-test, NOT beforeAll: the harness's per-test BEGIN starts in the
  // FILE-level beforeEach, which runs before this one — so the admin row
  // lands inside the rollback boundary instead of autocommitting and
  // leaking across files (review finding raz.22 #5; harness.test.ts asserts
  // users is [] between tests).
  beforeEach(async () => {
    const { callAs } = await import("../harness/caller.js");
    const admin = await makeUser(db, { role: "admin", uiLanguage: "pl" });
    adminCaller = callAs(admin, db);
  });

  /** twaróg (winner) + twarożek (loser), both pl — the canonical
   * near-duplicate pair. Inserted fresh per test (rollback isolation). */
  async function seedPair(
    opts: {
      winnerLanguage?: string;
      loserLanguage?: string;
    } = {},
  ) {
    await db.insert(schema.foods).values([
      {
        id: TWAROG,
        canonicalKey: "twarog",
        language: opts.winnerLanguage ?? "pl",
        displayName: "twaróg",
        dataState: "complete",
      },
      {
        id: TWAROZEK,
        canonicalKey: "twarozek",
        language: opts.loserLanguage ?? "pl",
        displayName: "twarożek",
        dataState: "complete",
      },
    ]);
  }

  async function aliasesOf(foodId: string) {
    const rows = await db
      .select({
        name: schema.foodAliases.name,
        source: schema.foodAliases.source,
      })
      .from(schema.foodAliases)
      .where(eq(schema.foodAliases.foodId, foodId));
    return rows.map((r) => r.name).sort();
  }

  it("rejects non-admin callers with FORBIDDEN (merge and preview)", async () => {
    await seedPair();
    await expect(
      caller.foods.merge({ id: TWAROZEK, intoFoodId: TWAROG }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller.foods.mergePreview({ id: TWAROZEK, intoFoodId: TWAROG }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("merges: repoints every ingredient line and deletes exactly one food row", async () => {
    await seedPair();
    const r1 = await makeRecipe(db);
    const r2 = await makeRecipe(db);
    await db.insert(schema.ingredientLines).values([
      { recipeId: r1.id, position: 1, rawText: "twarożek", foodId: TWAROZEK },
      { recipeId: r1.id, position: 2, rawText: "twarożek", foodId: TWAROZEK },
      { recipeId: r2.id, position: 1, rawText: "twaróg", foodId: TWAROG },
    ]);
    const foodsBefore = await db
      .select({ id: schema.foods.id })
      .from(schema.foods);

    await adminCaller.foods.merge({ id: TWAROZEK, intoFoodId: TWAROG });

    // Exactly one food row deleted — the loser.
    const foodsAfter = await db
      .select({ id: schema.foods.id })
      .from(schema.foods);
    expect(foodsAfter.length).toBe(foodsBefore.length - 1);
    expect(foodsAfter.some((f) => f.id === TWAROZEK)).toBe(false);
    // Every line — the loser's two AND the winner's one — now points at the
    // winner.
    const lines = await db
      .select({ foodId: schema.ingredientLines.foodId })
      .from(schema.ingredientLines);
    expect(lines).toHaveLength(3);
    for (const line of lines) expect(line.foodId).toBe(TWAROG);
  });

  it("demotes the loser's key + display name and moves its aliases, all with source='merge'", async () => {
    await seedPair();
    await db.insert(schema.foodAliases).values([
      { foodId: TWAROZEK, name: "twarozek serowy", source: "user" },
      { foodId: TWAROZEK, name: "serek", source: "llm" },
    ]);

    await adminCaller.foods.merge({ id: TWAROZEK, intoFoodId: TWAROG });

    const aliases = await db
      .select({
        name: schema.foodAliases.name,
        source: schema.foodAliases.source,
      })
      .from(schema.foodAliases)
      .where(eq(schema.foodAliases.foodId, TWAROG));
    expect(aliases.map((a) => a.name).sort()).toEqual([
      "serek",
      "twarozek", // loser's canonical key
      "twarozek serowy", // loser's own alias, moved across
      "twarożek", // loser's display name
    ]);
    for (const alias of aliases) expect(alias.source).toBe("merge");
    // The loser's original alias rows died with it (cascade).
    expect(await aliasesOf(TWAROZEK)).toEqual([]);
  });

  it("returns the merged target with its new alias set and usage count", async () => {
    await seedPair();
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

    const result = await adminCaller.foods.merge({
      id: TWAROZEK,
      intoFoodId: TWAROG,
    });

    expect(result).toMatchObject({
      id: TWAROG,
      displayName: "twaróg", // the TARGET's name is kept
      language: "pl",
      usageCount: 2, // both lines now count for the winner
    });
    expect([...result.aliases].sort()).toEqual(["twarozek", "twarożek"]);
    // Canonical key is a match target only — never sent to the client.
    expect(result).not.toHaveProperty("canonicalKey");
  });

  it("re-matching the loser's old name afterwards resolves to the target (no new food)", async () => {
    await seedPair();
    await adminCaller.foods.merge({ id: TWAROZEK, intoFoodId: TWAROG });

    const result = await caller.foods.create({
      displayName: "twarożek",
      language: "pl",
    });
    expect(result.created).toBe(false);
    expect(result.food.id).toBe(TWAROG);
  });

  it("rejects a cross-language merge with a readable error naming both languages", async () => {
    await seedPair({ winnerLanguage: "en" });
    const err = await adminCaller.foods
      .merge({ id: TWAROZEK, intoFoodId: TWAROG })
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "BAD_REQUEST" });
    const message = (err as { message: string }).message;
    expect(message).toContain("pl");
    expect(message).toContain("en");
    // Nothing changed: both foods still exist.
    expect(
      await db.select({ id: schema.foods.id }).from(schema.foods),
    ).toHaveLength(2);
  });

  it("rejects merging a food into itself", async () => {
    await seedPair();
    await expect(
      adminCaller.foods.merge({ id: TWAROG, intoFoodId: TWAROG }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("mergePreview reports the blast radius without mutating anything", async () => {
    await seedPair();
    await db.insert(schema.foodAliases).values([
      { foodId: TWAROZEK, name: "serek", source: "llm" },
      // The winner already matches 'twarozek' — the preview must NOT count
      // it as a row to create (the merge's onConflictDoNothing would skip it).
      { foodId: TWAROG, name: "twarozek", source: "user" },
    ]);
    const recipe = await makeRecipe(db);
    await db.insert(schema.ingredientLines).values([
      {
        recipeId: recipe.id,
        position: 1,
        rawText: "twarożek",
        foodId: TWAROZEK,
      },
      {
        recipeId: recipe.id,
        position: 2,
        rawText: "twarożek",
        foodId: TWAROZEK,
      },
    ]);

    const preview = await adminCaller.foods.mergePreview({
      id: TWAROZEK,
      intoFoodId: TWAROG,
    });

    expect(preview).toMatchObject({
      winner: { id: TWAROG, displayName: "twaróg", language: "pl" },
      loser: { id: TWAROZEK, displayName: "twarożek", language: "pl" },
      affectedLines: 2,
    });
    // Loser key 'twarozek' is skipped (winner already matches it); loser
    // display name + moved alias remain.
    expect(preview.aliasesToCreate).toEqual(["serek", "twarożek"]);

    // Nothing was mutated: foods, lines, aliases, tombstones all untouched.
    expect(
      await db.select({ id: schema.foods.id }).from(schema.foods),
    ).toHaveLength(2);
    const lines = await db
      .select({ foodId: schema.ingredientLines.foodId })
      .from(schema.ingredientLines);
    expect(lines).toHaveLength(2);
    for (const line of lines) expect(line.foodId).toBe(TWAROZEK);
    expect(await db.select().from(schema.foodRedirects)).toHaveLength(0);
    expect(await aliasesOf(TWAROG)).toEqual(["twarozek"]);
  });

  it("a chained merge repoints earlier tombstones so stale ids keep resolving", async () => {
    // The flagship flow, now one step longer: foods.create hands a client
    // provisional id P; the canonicalise job merges P into B (tombstone
    // P->B); an admin then merges B into C. The P->B tombstone must be
    // repointed to C — not cascade-deleted with B (review finding raz.22
    // #1) — or byId(P) starts throwing NOT_FOUND.
    const PROVISIONAL = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5";
    await seedPair(); // winner = TWAROG (C), loser = TWAROZEK (B)
    await db.insert(schema.foodRedirects).values({
      foodId: PROVISIONAL,
      mergedInto: TWAROZEK, // P->B from the canonicalise job
    });

    await adminCaller.foods.merge({ id: TWAROZEK, intoFoodId: TWAROG });

    // The tombstone survived the cascade and now points at C.
    const [redirect] = await db
      .select({ mergedInto: schema.foodRedirects.mergedInto })
      .from(schema.foodRedirects)
      .where(eq(schema.foodRedirects.foodId, PROVISIONAL));
    expect(redirect?.mergedInto).toBe(TWAROG);
    // And byId(P) resolves all the way through the chain.
    const resolved = await caller.foods.byId({ id: PROVISIONAL });
    expect(resolved.id).toBe(TWAROG);
  });

  it("mergePreview dedupes alias names case-insensitively (citext)", async () => {
    await seedPair();
    await db.insert(schema.foodAliases).values([
      // Winner already matches the loser's key under a different case —
      // citext makes them the same row, so the preview must not count it.
      { foodId: TWAROG, name: "Twarozek", source: "user" },
      // Loser-side case-variant of its own display name — one row either way.
      { foodId: TWAROZEK, name: "TWAROŻEK", source: "llm" },
    ]);

    const preview = await adminCaller.foods.mergePreview({
      id: TWAROZEK,
      intoFoodId: TWAROG,
    });
    expect(preview.aliasesToCreate).toEqual(["twarożek"]);

    // The real merge agrees with the preview: exactly one new alias, the
    // winner's "Twarozek" untouched, no lowercase twin created.
    await adminCaller.foods.merge({ id: TWAROZEK, intoFoodId: TWAROG });
    const aliases = await db
      .select({
        name: schema.foodAliases.name,
        source: schema.foodAliases.source,
      })
      .from(schema.foodAliases)
      .where(eq(schema.foodAliases.foodId, TWAROG));
    expect(aliases.map((a) => a.name).sort()).toEqual(["Twarozek", "twarożek"]);
    expect(
      aliases.filter((a) => a.name.toLowerCase() === "twarozek"),
    ).toHaveLength(1);
  });

  it("is atomic: an injected failure at step 5 (alias insert) leaves zero changes", async () => {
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
        // Proxy the TRANSACTION handle, exactly as the router's
        // ctx.db.transaction(tx => mergeFood({ tx })) passes it (review
        // finding raz.22 #4): a failure at step 5 (alias insert) must roll
        // back the repoint (step 3) that already ran.
        const failingTx = new Proxy(tx, {
          get(target, prop, receiver) {
            if (prop === "insert") {
              return (table: unknown) => {
                if (table === schema.foodAliases) {
                  throw new Error("injected failure at step 5");
                }
                return (target as unknown as Db).insert(table as never);
              };
            }
            return Reflect.get(target, prop, receiver);
          },
        }) as unknown as Db;
        await mergeFood({ loserId: TWAROZEK, winnerId: TWAROG, tx: failingTx });
      }),
    ).rejects.toThrow("injected failure at step 5");

    // Zero changes: both foods, the line still on the loser, no aliases
    // moved, no tombstone.
    expect(
      await db.select({ id: schema.foods.id }).from(schema.foods),
    ).toHaveLength(2);
    const [line] = await db
      .select({ foodId: schema.ingredientLines.foodId })
      .from(schema.ingredientLines);
    expect(line?.foodId).toBe(TWAROZEK);
    expect(await aliasesOf(TWAROG)).toEqual([]);
    expect(await db.select().from(schema.foodRedirects)).toHaveLength(0);
  });
});

describe("auth", () => {
  it("requires a signed-in user", async () => {
    const { callAs } = await import("../harness/caller.js");
    const anon = callAs(null, db);
    await expect(anon.foods.search({ q: "twarog" })).rejects.toBeInstanceOf(
      TRPCError,
    );
    await expect(
      anon.foods.create({ displayName: "twaróg", language: "pl" }),
    ).rejects.toBeInstanceOf(TRPCError);
  });
});
