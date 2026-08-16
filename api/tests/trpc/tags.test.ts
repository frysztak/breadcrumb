import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";

import * as schema from "../../src/db/schema/index.js";
import { normaliseTagName } from "../../src/domain/tags/normalise.js";
import { useRollback, useTestDb, type Db } from "../harness/db.js";

/**
 * breadcrumb-raz.17 acceptance, tags side (trpc/routers/tags.ts), exercised
 * through the in-process tRPC caller against the shared harness.
 *
 * Acceptance coverage:
 *  - tags.list returns correct usageCount and drops to 0 after the recipe
 *    is deleted (recipe_tags cascade)
 *  - renaming "obiad" to "Kolacja" when "kolacja" exists returns CONFLICT
 *    and writes nothing
 *  - non-admin tags.delete => FORBIDDEN (admin delete cascades)
 *
 * Plus the contract the acceptance implies: rename works and stores the
 * normalised key, list sorts by usage desc and pages on its cursor.
 */

useRollback();

type CallAs = (typeof import("../harness/caller.js"))["callAs"];

let db: Db;
let caller: ReturnType<CallAs>;
let adminCaller: ReturnType<CallAs>;
let makeUser: (typeof import("../harness/factories.js"))["makeUser"];
let makeRecipe: (typeof import("../harness/factories.js"))["makeRecipe"];

beforeAll(async () => {
  ({ db } = await useTestDb());
  const { callAs } = await import("../harness/caller.js");
  ({ makeUser, makeRecipe } = await import("../harness/factories.js"));
  caller = callAs(await makeUser(db), db);
  adminCaller = callAs(await makeUser(db, { role: "admin" }), db);
}, 180_000);

async function makeTag(name: string): Promise<schema.Tag> {
  const [tag] = await db
    .insert(schema.tags)
    .values({ name, normalisedName: normaliseTagName(name) })
    .returning();
  if (tag === undefined) throw new Error("makeTag: insert returned no row");
  return tag;
}

/** Links a recipe to tags directly (resolveTags is the recipe-write path). */
async function linkTags(recipeId: string, tagIds: string[]) {
  if (tagIds.length === 0) return;
  await db
    .insert(schema.recipeTags)
    .values(tagIds.map((tagId) => ({ recipeId, tagId })));
}

describe("tags.list", () => {
  it("returns usageCount per tag, sorted by usage desc", async () => {
    const obiad = await makeTag("Obiad");
    const kolacja = await makeTag("Kolacja");
    const sniadanie = await makeTag("Śniadanie");
    const recipe1 = await makeRecipe(db);
    const recipe2 = await makeRecipe(db);
    await linkTags(recipe1.id, [obiad.id, kolacja.id]);
    await linkTags(recipe2.id, [obiad.id]);

    const { items, nextCursor } = await caller.tags.list({});
    expect(nextCursor).toBeNull();
    expect(items).toEqual([
      expect.objectContaining({ id: obiad.id, name: "Obiad", usageCount: 2 }),
      expect.objectContaining({ id: kolacja.id, usageCount: 1 }),
      expect.objectContaining({ id: sniadanie.id, usageCount: 0 }),
    ]);
  });

  it("drops the count to 0 after the recipe is deleted (acceptance)", async () => {
    const tag = await makeTag("Obiad");
    const recipe = await makeRecipe(db);
    await linkTags(recipe.id, [tag.id]);

    expect((await caller.tags.list({})).items[0]?.usageCount).toBe(1);

    await db.delete(schema.recipes).where(eq(schema.recipes.id, recipe.id));
    expect((await caller.tags.list({})).items[0]).toMatchObject({
      id: tag.id,
      usageCount: 0,
    });
  });

  it("filters by q and pages on the cursor", async () => {
    const obiad = await makeTag("Obiad");
    await makeTag("Kolacja");
    await makeTag("Makaron");
    const recipe = await makeRecipe(db);
    await linkTags(recipe.id, [obiad.id]);

    expect(
      (await caller.tags.list({ q: "obi" })).items.map((i) => i.name),
    ).toEqual(["Obiad"]);

    // Page size 1 over 3 tags: usage desc, then name asc among ties.
    const page1 = await caller.tags.list({ limit: 1 });
    expect(page1.items.map((i) => i.name)).toEqual(["Obiad"]);
    const page2 = await caller.tags.list({
      cursor: page1.nextCursor!,
      limit: 1,
    });
    expect(page2.items.map((i) => i.name)).toEqual(["Kolacja"]);
    const page3 = await caller.tags.list({
      cursor: page2.nextCursor!,
      limit: 1,
    });
    expect(page3.items.map((i) => i.name)).toEqual(["Makaron"]);
    expect(page3.nextCursor).toBeNull();
  });
});

describe("tags.rename", () => {
  it("renames a tag and stores the normalised key", async () => {
    const tag = await makeTag("Obiad");
    await expect(
      caller.tags.rename({ id: tag.id, name: "  Kolacja " }),
    ).resolves.toEqual({ tag: { id: tag.id, name: "Kolacja" } });
    const [row] = await db
      .select()
      .from(schema.tags)
      .where(eq(schema.tags.id, tag.id));
    expect(row).toMatchObject({ name: "Kolacja", normalisedName: "kolacja" });
  });

  it("returns CONFLICT and writes nothing when the normalised name exists (acceptance)", async () => {
    const obiad = await makeTag("obiad");
    await makeTag("kolacja");

    await expect(
      caller.tags.rename({ id: obiad.id, name: "Kolacja" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });

    const [row] = await db
      .select()
      .from(schema.tags)
      .where(eq(schema.tags.id, obiad.id));
    expect(row).toMatchObject({ name: "obiad", normalisedName: "obiad" });
    expect((await caller.tags.list({})).items).toHaveLength(2);
  });
});

describe("tags.delete", () => {
  it("a non-admin gets FORBIDDEN (acceptance)", async () => {
    const tag = await makeTag("Obiad");
    await expect(caller.tags.delete({ id: tag.id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect((await caller.tags.list({})).items).toHaveLength(1);
  });

  it("admin delete removes the tag and cascades recipe_tags", async () => {
    const tag = await makeTag("Obiad");
    const recipe = await makeRecipe(db);
    await linkTags(recipe.id, [tag.id]);

    await expect(adminCaller.tags.delete({ id: tag.id })).resolves.toEqual({
      ok: true,
    });
    expect((await caller.tags.list({})).items).toHaveLength(0);
    expect(
      await db
        .select()
        .from(schema.recipeTags)
        .where(eq(schema.recipeTags.tagId, tag.id)),
    ).toHaveLength(0);
    expect(
      await db
        .select({ id: schema.recipes.id })
        .from(schema.recipes)
        .where(eq(schema.recipes.id, recipe.id)),
    ).toHaveLength(1);
  });
});
