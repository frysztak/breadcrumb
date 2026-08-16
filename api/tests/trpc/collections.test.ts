import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";

import * as schema from "../../src/db/schema/index.js";
import { useRollback, useTestDb, type Db } from "../harness/db.js";

/**
 * breadcrumb-raz.17 acceptance, collections side (trpc/routers/collections.ts),
 * exercised through the in-process tRPC caller against the shared harness.
 *
 * Acceptance coverage:
 *  - collections are invisible to other users, including admins
 *  - reorder persists positions; byId returns them in that order
 *
 * Plus the contract the acceptance implies: addRecipes appends and ignores
 * duplicates, removeRecipes removes only the listed recipes, list carries
 * recipeCount, and byId pages on position with the shared card projection.
 */

useRollback();

type CallAs = (typeof import("../harness/caller.js"))["callAs"];

let db: Db;
let caller: ReturnType<CallAs>;
let makeUser: (typeof import("../harness/factories.js"))["makeUser"];
let makeRecipe: (typeof import("../harness/factories.js"))["makeRecipe"];

beforeAll(async () => {
  ({ db } = await useTestDb());
  const { callAs } = await import("../harness/caller.js");
  ({ makeUser, makeRecipe } = await import("../harness/factories.js"));
  caller = callAs(await makeUser(db), db);
}, 180_000);

async function createCollection(name = "Favourites") {
  return caller.collections.create({ name });
}

async function addRecipes(id: string, recipeIds: string[]) {
  return caller.collections.addRecipes({ id, recipeIds });
}

describe("authorisation", () => {
  it("collections are invisible to other users, including admins (acceptance)", async () => {
    const { collection } = await createCollection();
    const recipe = await makeRecipe(db);
    await addRecipes(collection.id, [recipe.id]);

    const other = await makeUser(db);
    const otherCaller = (await import("../harness/caller.js")).callAs(
      other,
      db,
    );
    const admin = await makeUser(db, { role: "admin" });
    const adminCaller = (await import("../harness/caller.js")).callAs(
      admin,
      db,
    );

    for (const c of [otherCaller, adminCaller]) {
      await expect(c.collections.list()).resolves.toEqual({ items: [] });
      await expect(
        c.collections.byId({ id: collection.id }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(
        c.collections.rename({ id: collection.id, name: "Hijacked" }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(
        c.collections.delete({ id: collection.id }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    }

    // The owner still sees their own collection, untouched.
    const { items } = await caller.collections.list();
    expect(items).toEqual([
      expect.objectContaining({ id: collection.id, name: "Favourites" }),
    ]);
  });
});

describe("membership + ordering", () => {
  it("addRecipes appends at the end and ignores duplicates", async () => {
    const { collection } = await createCollection();
    const [r1, r2, r3] = await Promise.all([
      makeRecipe(db),
      makeRecipe(db),
      makeRecipe(db),
    ]);

    await addRecipes(collection.id, [r1.id, r2.id]);
    // r2 is a dupe, r3 appends.
    await addRecipes(collection.id, [r2.id, r3.id]);

    const byId = await caller.collections.byId({ id: collection.id });
    expect(byId.items.map((i) => i.id)).toEqual([r1.id, r2.id, r3.id]);
  });

  it("reorder persists positions; byId returns them in that order (acceptance)", async () => {
    const { collection } = await createCollection();
    const [r1, r2, r3] = await Promise.all([
      makeRecipe(db),
      makeRecipe(db),
      makeRecipe(db),
    ]);
    await addRecipes(collection.id, [r1.id, r2.id, r3.id]);

    await caller.collections.reorder({
      id: collection.id,
      recipeIds: [r3.id, r1.id, r2.id],
    });

    const byId = await caller.collections.byId({ id: collection.id });
    expect(byId.items.map((i) => i.id)).toEqual([r3.id, r1.id, r2.id]);

    // Positions are actually persisted, not a projection trick.
    const rows = await db
      .select()
      .from(schema.collectionRecipes)
      .where(eq(schema.collectionRecipes.collectionId, collection.id));
    expect(new Map(rows.map((r) => [r.recipeId, r.position]))).toEqual(
      new Map([
        [r3.id, 0],
        [r1.id, 1],
        [r2.id, 2],
      ]),
    );
  });

  it("reorder rejects a partial ordering, leaving the collection intact", async () => {
    const { collection } = await createCollection();
    const [r1, r2] = await Promise.all([makeRecipe(db), makeRecipe(db)]);
    await addRecipes(collection.id, [r1.id, r2.id]);

    await expect(
      caller.collections.reorder({ id: collection.id, recipeIds: [r1.id] }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      caller.collections.reorder({
        id: collection.id,
        recipeIds: [r1.id, r1.id],
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    const byId = await caller.collections.byId({ id: collection.id });
    expect(byId.items.map((i) => i.id)).toEqual([r1.id, r2.id]);
  });

  it("removeRecipes removes only the listed recipes", async () => {
    const { collection } = await createCollection();
    const [r1, r2] = await Promise.all([makeRecipe(db), makeRecipe(db)]);
    await addRecipes(collection.id, [r1.id, r2.id]);

    await caller.collections.removeRecipes({
      id: collection.id,
      recipeIds: [r2.id],
    });

    const byId = await caller.collections.byId({ id: collection.id });
    expect(byId.items.map((i) => i.id)).toEqual([r1.id]);
  });
});

describe("byId", () => {
  it("returns the shared card projection, cursor-paginated on position", async () => {
    const { collection } = await createCollection();
    const recipe = await makeRecipe(db, { title: "Zurek" });
    const second = await makeRecipe(db, { title: "Pierogi" });
    const [tag] = await db
      .insert(schema.tags)
      .values({ name: "Obiad", normalisedName: "obiad" })
      .returning();
    await db
      .insert(schema.recipeTags)
      .values({ recipeId: recipe.id, tagId: tag!.id });
    await addRecipes(collection.id, [recipe.id, second.id]);

    const page1 = await caller.collections.byId({
      id: collection.id,
      limit: 1,
    });
    expect(page1.collection).toEqual({
      id: collection.id,
      name: "Favourites",
      kind: "manual",
    });
    expect(page1.items).toEqual([
      {
        id: recipe.id,
        title: "Zurek",
        servings: null,
        state: "draft",
        createdAt: expect.any(Date) as Date,
        tags: ["Obiad"],
        mainImageThumbUrl: null,
        archived: false,
      },
    ]);
    expect(page1.nextCursor).not.toBeNull();

    const page2 = await caller.collections.byId({
      id: collection.id,
      cursor: page1.nextCursor!,
      limit: 1,
    });
    expect(page2.items.map((i) => i.id)).toEqual([second.id]);
    expect(page2.nextCursor).toBeNull();

    // Archived recipes stay members but are flagged, not passed off as
    // normal cards (raz.17 review: byId archive flag).
    await db
      .update(schema.recipes)
      .set({ archivedAt: new Date() })
      .where(eq(schema.recipes.id, second.id));
    const afterArchive = await caller.collections.byId({ id: collection.id });
    expect(afterArchive.items.map((i) => i.archived)).toEqual([false, true]);
  });

  it("create/rename/delete lifecycle keeps list recipeCount correct", async () => {
    const { collection } = await createCollection("Weeknights");
    const [r1, r2] = await Promise.all([makeRecipe(db), makeRecipe(db)]);
    await addRecipes(collection.id, [r1.id, r2.id]);

    await expect(
      caller.collections.rename({ id: collection.id, name: "Weekend" }),
    ).resolves.toEqual({
      collection: { id: collection.id, name: "Weekend", kind: "manual" },
    });

    expect(await caller.collections.list()).toEqual({
      items: [
        expect.objectContaining({
          id: collection.id,
          name: "Weekend",
          kind: "manual",
          recipeCount: 2,
        }),
      ],
    });

    await caller.collections.delete({ id: collection.id });
    expect(await caller.collections.list()).toEqual({ items: [] });
    // Membership cascaded with the collection.
    expect(
      await db
        .select()
        .from(schema.collectionRecipes)
        .where(eq(schema.collectionRecipes.collectionId, collection.id)),
    ).toHaveLength(0);
  });
});
