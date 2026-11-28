import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";

import * as schema from "../../src/db/schema/index.js";
import type { RecipeInput } from "../../src/domain/recipes/schemas.js";
import { useRollback, useTestDb, type Db } from "../harness/db.js";

/**
 * breadcrumb-raz.16 acceptance, router side (trpc/routers/recipes.ts).
 * Exercised through the in-process tRPC caller against the shared harness.
 *
 * Acceptance coverage:
 *  - create -> byId round-trips EVERY field, including "to taste" lines
 *    (both quantities NULL) and unmatched foods (food_id NULL)
 *  - two concurrent updates: both succeed, the second returns stale:true,
 *    version ends at 3 (LAST-WRITE-WINS, DESIGN §11)
 *  - list is keyset-paginated (no OFFSET in the generated SQL) and stable
 *    across inserts
 *  - tags ["Obiad"] then ["obiad "] reuse ONE tag row (normalised match)
 *  - archived recipes are absent from the default list and present with
 *    { archived: true }
 *
 * Plus: q/tagIds/state filters + card projection, wholesale step/line
 * replacement on update, delete authz (admin or importer only), image
 * procedures.
 */

useRollback();

type CallAs = (typeof import("../harness/caller.js"))["callAs"];

let db: Db;
let caller: ReturnType<CallAs>;
let adminCaller: ReturnType<CallAs>;
let user: NonNullable<import("../../src/context.js").Context["user"]>;
let admin: NonNullable<import("../../src/context.js").Context["user"]>;
let makeUser: (typeof import("../harness/factories.js"))["makeUser"];
let makeFood: (typeof import("../harness/factories.js"))["makeFood"];

const BASE = new Date("2026-01-01T00:00:00.000Z");
let seq = 0;
function uniqueBlob(overrides: Partial<typeof schema.blobs.$inferInsert> = {}) {
  seq += 1;
  return {
    sha256: (seq + 1).toString(16).padStart(64, "0"),
    size: 10,
    mime: "image/png",
    backendKey: `t/${seq}`,
    ...overrides,
  };
}

/** The whole-document shape the editor/LLM posts (raz.16 schemas). */
function doc(overrides: Partial<RecipeInput> = {}): RecipeInput {
  return {
    title: "Test Recipe",
    state: "draft",
    tags: [],
    steps: [{ position: 1, text: "Preheat the oven" }],
    ingredients: [
      { position: 1, rawText: "2 cups flour", matchState: "unmatched" },
    ],
    ...overrides,
  };
}

beforeAll(async () => {
  ({ db } = await useTestDb());
  const { callAs } = await import("../harness/caller.js");
  const factories = await import("../harness/factories.js");
  ({ makeUser, makeFood } = factories);
  user = await makeUser(db);
  admin = await makeUser(db, { role: "admin" });
  caller = callAs(user, db);
  adminCaller = callAs(admin, db);
}, 180_000);

describe("recipes.create + byId round-trip (acceptance)", () => {
  it("round-trips every field, including to-taste lines and unmatched foods", async () => {
    const food = await makeFood(db);
    const created = await caller.recipes.create(
      doc({
        title: "  Zurek  ",
        language: "pl",
        servings: "4",
        notes: "serve with bread",
        state: "reviewed",
        tags: ["Obiad"],
        steps: [
          { position: 1, text: "Simmer the sourdough base" },
          { position: 2, text: "Add sausage" },
        ],
        ingredients: [
          {
            position: 1,
            rawText: "200 g kielbasa",
            quantityMin: "200",
            unit: "g",
            foodId: food.id,
            matchState: "matched",
          },
          // "to taste": BOTH quantities NULL — must persist (raz.16 rule).
          { position: 2, rawText: "salt to taste", matchState: "unmatched" },
          // Unmatched food: food_id NULL + match_state unmatched — persists.
          {
            position: 3,
            rawText: "some mystery ingredient",
            matchState: "unmatched",
          },
        ],
      }),
    );

    expect(created.title).toBe("Zurek"); // trimmed
    expect(created).toMatchObject({
      language: "pl",
      servings: "4",
      notes: "serve with bread",
      state: "reviewed",
      version: 1,
      tags: [{ id: expect.any(String), name: "Obiad" }],
      authorUserId: user.id,
      authorDisplayName: user.displayName,
      importedByDisplayName: null,
      mainImageThumbUrl: null,
    });
    expect(created.steps.map((s) => s.text)).toEqual([
      "Simmer the sourdough base",
      "Add sausage",
    ]);
    expect(created.ingredientLines).toEqual([
      expect.objectContaining({
        position: 1,
        rawText: "200 g kielbasa",
        quantityMin: "200",
        unit: "g",
        foodId: food.id,
        matchState: "matched",
        foodName: "Test Food",
      }),
      expect.objectContaining({
        position: 2,
        rawText: "salt to taste",
        quantityMin: null,
        quantityMax: null,
        matchState: "unmatched",
      }),
      expect.objectContaining({
        position: 3,
        rawText: "some mystery ingredient",
        foodId: null,
        matchState: "unmatched",
      }),
    ]);

    // byId returns the same document.
    const fetched = await caller.recipes.byId({ id: created.id });
    expect(fetched).toEqual(created);
    expect(fetched.ingredientLines).toHaveLength(3);
    expect(fetched.ingredientLines[1]!.quantityMin).toBeNull();
  });
});

describe("section headings (2dn.23 acceptance)", () => {
  it("round-trips grouped ingredients and grouped steps, preserving runs and order", async () => {
    const created = await caller.recipes.create(
      doc({
        title: "Sectioned",
        steps: [
          { position: 1, text: "Make the base", section: "Preparation (base)" },
          {
            position: 2,
            text: "Make the topping",
            section: "Preparation (topping)",
          },
          // Two non-adjacent runs with the same heading are TWO groups —
          // never deduped or merged (model rule).
          {
            position: 3,
            text: "Back to the base",
            section: "Preparation (base)",
          },
          { position: 4, text: "Standalone final step" },
        ],
        ingredients: [
          {
            position: 1,
            rawText: "200 g flour",
            matchState: "unmatched",
            section: "Ingredients (base)",
          },
          {
            position: 2,
            rawText: "100 g sugar",
            matchState: "unmatched",
            section: "Ingredients (topping)",
          },
          { position: 3, rawText: "salt", matchState: "unmatched" },
        ],
      }),
    );

    expect(
      created.steps.map((s) => ({ text: s.text, section: s.section })),
    ).toEqual([
      { text: "Make the base", section: "Preparation (base)" },
      { text: "Make the topping", section: "Preparation (topping)" },
      { text: "Back to the base", section: "Preparation (base)" },
      { text: "Standalone final step", section: null },
    ]);
    expect(
      created.ingredientLines.map((l) => ({
        rawText: l.rawText,
        section: l.section,
      })),
    ).toEqual([
      { rawText: "200 g flour", section: "Ingredients (base)" },
      { rawText: "100 g sugar", section: "Ingredients (topping)" },
      { rawText: "salt", section: null },
    ]);

    // byId returns the identical document.
    const fetched = await caller.recipes.byId({ id: created.id });
    expect(fetched.steps).toEqual(created.steps);
    expect(fetched.ingredientLines).toEqual(created.ingredientLines);
  });

  it("normalises section on write: trim, inner-whitespace collapse, empty -> NULL", async () => {
    const created = await caller.recipes.create(
      doc({
        steps: [
          { position: 1, text: "Step", section: "  Preparation  (sauce)   " },
          { position: 2, text: "Step two", section: "   " },
        ],
        ingredients: [
          { position: 1, rawText: "x", matchState: "unmatched", section: "" },
          { position: 2, rawText: "y", matchState: "unmatched", section: null },
        ],
      }),
    );

    expect(created.steps.map((s) => s.section)).toEqual([
      "Preparation (sauce)",
      null, // whitespace-only -> NULL
    ]);
    expect(created.ingredientLines.map((l) => l.section)).toEqual([null, null]);

    // The stored rows agree with the document (nothing reconstructs a
    // heading at read time).
    const stepRows = await db
      .select({ section: schema.steps.section })
      .from(schema.steps)
      .where(eq(schema.steps.recipeId, created.id))
      .orderBy(schema.steps.position);
    expect(stepRows.map((r) => r.section)).toEqual([
      "Preparation (sauce)",
      null,
    ]);
  });

  it("rejects a section longer than 200 chars", async () => {
    await expect(
      caller.recipes.create(
        doc({
          steps: [{ position: 1, text: "Step", section: "x".repeat(201) }],
        }),
      ),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});

describe("tag resolution (acceptance)", () => {
  it('reuses ONE tag row for ["Obiad"] then ["obiad "]', async () => {
    await caller.recipes.create(doc({ tags: ["Obiad"] }));
    await caller.recipes.create(doc({ tags: [" obiad "], title: "Second" }));

    const rows = await db
      .select({
        id: schema.tags.id,
        name: schema.tags.name,
        normalisedName: schema.tags.normalisedName,
      })
      .from(schema.tags);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: "Obiad", normalisedName: "obiad" });

    // Both recipes link to the same tag.
    const links = await db.select().from(schema.recipeTags);
    expect(links).toHaveLength(2);
    expect(links.every((l) => l.tagId === rows[0]!.id)).toBe(true);
  });
});

describe("recipes.list (acceptance: keyset + stable)", () => {
  it("uses keyset pagination — the generated SQL has no OFFSET", async () => {
    // Direct inserts with distinct created_at (frozen time stamps every
    // caller.create identically, which would defeat the cursor test).
    const insert = async (title: string, createdAt: Date) => {
      const [row] = await db
        .insert(schema.recipes)
        .values({ title, createdAt })
        .returning({ id: schema.recipes.id });
      return row!.id;
    };
    await insert("A", BASE);
    await insert("B", new Date(BASE.getTime() + 60_000));
    await insert("C", new Date(BASE.getTime() + 120_000));

    const page1 = await caller.recipes.list({ limit: 2 });
    expect(page1.items.map((i) => i.title)).toEqual(["C", "B"]);
    expect(page1.nextCursor).not.toBeNull();

    // Stable across an insert: a newer recipe landing between pages must not
    // disturb the second page (keyset window is strictly older).
    await insert("D", new Date(BASE.getTime() + 180_000));
    const page2 = await caller.recipes.list({ cursor: page1.nextCursor! });
    expect(page2.items.map((i) => i.title)).toEqual(["A"]);
    expect(page2.nextCursor).toBeNull();
  });

  it("excludes archived by default and includes them with archived:true", async () => {
    const active = await caller.recipes.create(doc({ title: "Active" }));
    const archived = await caller.recipes.create(doc({ title: "Archived" }));
    await caller.recipes.archive({ id: archived.id });

    const activeOnly = await caller.recipes.list({});
    const titles = activeOnly.items.map((i) => i.title);
    expect(titles).toContain("Active");
    expect(titles).not.toContain("Archived");

    const archivedOnly = await caller.recipes.list({ archived: true });
    expect(archivedOnly.items.map((i) => i.title)).toEqual(["Archived"]);
    expect(active.id).not.toBeUndefined();
  });

  it("hides imported drafts but keeps manual drafts until approval", async () => {
    const manual = await caller.recipes.create(
      doc({ title: "Manual draft", state: "draft" }),
    );
    const [pending] = await db
      .insert(schema.recipes)
      .values({
        title: "Pending import",
        state: "draft",
        importedByUserId: user.id,
      })
      .returning();
    const [approved] = await db
      .insert(schema.recipes)
      .values({
        title: "Approved import",
        state: "reviewed",
        importedByUserId: user.id,
      })
      .returning();

    const all = await caller.recipes.list({});
    const titles = all.items.map((item) => item.title);
    expect(titles).toContain(manual.title);
    expect(titles).not.toContain(pending!.title);
    expect(titles).toContain(approved!.title);

    const drafts = await caller.recipes.list({ state: "draft" });
    expect(drafts.items.map((item) => item.title)).toContain(manual.title);
    expect(drafts.items.map((item) => item.title)).not.toContain(
      pending!.title,
    );
  });

  it("filters by q, state and tagIds (AND)", async () => {
    const t1 = await caller.recipes.create(
      doc({ title: "Chicken Soup", state: "reviewed", tags: ["obiad"] }),
    );
    await caller.recipes.create(
      doc({ title: "Beef Stew", state: "draft", tags: ["kolacja"] }),
    );

    const [tag] = await db
      .select({ id: schema.tags.id })
      .from(schema.tags)
      .where(eq(schema.tags.normalisedName, "obiad"));
    expect(tag).toBeDefined();

    const byQ = await caller.recipes.list({ q: "chicken" });
    expect(byQ.items.map((i) => i.title)).toEqual(["Chicken Soup"]);

    const byState = await caller.recipes.list({ state: "reviewed" });
    expect(byState.items.map((i) => i.title)).toEqual(["Chicken Soup"]);

    const byTag = await caller.recipes.list({ tagIds: [tag!.id] });
    expect(byTag.items.map((i) => i.id)).toEqual([t1.id]);

    const byTagAndQ = await caller.recipes.list({
      q: "stew",
      tagIds: [tag!.id],
    });
    expect(byTagAndQ.items).toEqual([]);
  });

  it("returns the card projection with tags and main-image thumb url", async () => {
    const created = await caller.recipes.create(
      doc({ title: "Card", tags: ["x"], servings: "2" }),
    );
    const [blob] = await db
      .insert(schema.blobs)
      .values(uniqueBlob({ thumbKey: "t/thumb-1" }))
      .returning();
    const image = await caller.recipes.addImage({
      id: created.id,
      blobId: blob!.id,
    });
    await caller.recipes.setMainImage({
      id: created.id,
      recipeImageId: image.image!.id,
    });

    const { items } = await caller.recipes.list({});
    const card = items.find((i) => i.id === created.id)!;
    expect(card).toMatchObject({
      title: "Card",
      servings: "2",
      state: "draft",
      tags: ["x"],
      mainImageThumbUrl: `/api/blobs/${blob!.id}/thumb`,
    });
    expect(card).not.toHaveProperty("steps");
    expect(card).not.toHaveProperty("ingredientLines");
  });
});

describe("recipes.update (LAST-WRITE-WINS)", () => {
  it("persists a notes-only document: empty steps/ingredients on create AND update", async () => {
    // Regression: drizzle's .values([]) throws "at least one value" — the
    // inserts must be guarded so an empty steps/ingredients document is a
    // valid no-op, not a 500.
    const created = await caller.recipes.create(
      doc({ steps: [], ingredients: [], notes: "just notes" }),
    );
    expect(created.steps).toEqual([]);
    expect(created.ingredientLines).toEqual([]);

    // Adding content, then clearing it again, both round-trip.
    const withContent = await caller.recipes.update({
      id: created.id,
      version: 1,
      patch: doc({ title: "Has content" }),
    });
    expect(withContent.recipe.steps).toHaveLength(1);

    const cleared = await caller.recipes.update({
      id: created.id,
      version: 2,
      patch: doc({ title: "Cleared", steps: [], ingredients: [] }),
    });
    expect(cleared.recipe.steps).toEqual([]);
    expect(cleared.recipe.ingredientLines).toEqual([]);
  });

  it("both editors' saves succeed; the second is stale:true; version ends at 3", async () => {
    const created = await caller.recipes.create(doc({ title: "Original" }));
    expect(created.version).toBe(1);

    // The harness is a SINGLE connection (DATABASE_POOL_MAX=1), so true
    // parallel transactions cannot interleave savepoints — but the
    // LAST-WRITE-WINS contract is about two editors that READ the same
    // version: A saves (version 1 -> 2), then B, still holding version 1,
    // saves (2 -> 3, stale: true).
    const resA = await caller.recipes.update({
      id: created.id,
      version: 1,
      patch: doc({ title: "Edit A" }),
    });
    const resB = await caller.recipes.update({
      id: created.id,
      version: 1, // B read version 1 before A committed
      patch: doc({ title: "Edit B" }),
    });

    expect(resA.stale).toBe(false);
    expect(resB.stale).toBe(true);
    expect(resA.recipe.version).toBe(2);
    expect(resB.recipe.version).toBe(3);

    const fetched = await caller.recipes.byId({ id: created.id });
    expect(fetched.version).toBe(3);
  });
});

describe("recipes.archive / delete / images", () => {
  it("archive + unarchive toggle archived_at and bump version", async () => {
    const created = await caller.recipes.create(doc({}));
    await caller.recipes.archive({ id: created.id });
    let [row] = await db
      .select({
        archivedAt: schema.recipes.archivedAt,
        version: schema.recipes.version,
      })
      .from(schema.recipes)
      .where(eq(schema.recipes.id, created.id));
    expect(row!.archivedAt).not.toBeNull();
    expect(row!.version).toBe(2);

    await caller.recipes.unarchive({ id: created.id });
    [row] = await db
      .select({
        archivedAt: schema.recipes.archivedAt,
        version: schema.recipes.version,
      })
      .from(schema.recipes)
      .where(eq(schema.recipes.id, created.id));
    expect(row!.archivedAt).toBeNull();
    expect(row!.version).toBe(3);
  });

  it("delete is admin-or-importer only; author-only is FORBIDDEN", async () => {
    // Manually authored recipe: the author is NEITHER admin nor importer.
    const manual = await caller.recipes.create(doc({}));
    await expect(
      caller.recipes.delete({ id: manual.id }),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
    });

    // Imported recipe: the importer may delete their own.
    const [imported] = await db
      .insert(schema.recipes)
      .values({ title: "Imported", importedByUserId: user.id })
      .returning();
    await caller.recipes.delete({ id: imported!.id });
    const [gone] = await db
      .select()
      .from(schema.recipes)
      .where(eq(schema.recipes.id, imported!.id));
    expect(gone).toBeUndefined();

    // Admin may delete anything.
    const admins = await adminCaller.recipes.create(doc({}));
    await adminCaller.recipes.delete({ id: admins.id });
    const [gone2] = await db
      .select()
      .from(schema.recipes)
      .where(eq(schema.recipes.id, admins.id));
    expect(gone2).toBeUndefined();
  });

  it("addImage appends, setMainImage requires ownership, removeImage clears main", async () => {
    const created = await caller.recipes.create(doc({}));
    const [b1] = await db.insert(schema.blobs).values(uniqueBlob()).returning();
    const [b2] = await db.insert(schema.blobs).values(uniqueBlob()).returning();

    const first = await caller.recipes.addImage({
      id: created.id,
      blobId: b1!.id,
    });
    expect(first.image).toMatchObject({ position: 0 });
    const second = await caller.recipes.addImage({
      id: created.id,
      blobId: b2!.id,
    });
    expect(second.image).toMatchObject({ position: 1 });

    // An image that belongs to another recipe is NOT_FOUND for setMainImage.
    const other = await caller.recipes.create(doc({}));
    await expect(
      caller.recipes.setMainImage({
        id: other.id,
        recipeImageId: second.image!.id,
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    await caller.recipes.setMainImage({
      id: created.id,
      recipeImageId: first.image!.id,
    });
    let [row] = await db
      .select({ mainImageId: schema.recipes.mainImageId })
      .from(schema.recipes)
      .where(eq(schema.recipes.id, created.id));
    expect(row!.mainImageId).toBe(first.image!.id);

    // Removing the main image clears the pointer.
    await caller.recipes.removeImage({ recipeImageId: first.image!.id });
    [row] = await db
      .select({ mainImageId: schema.recipes.mainImageId })
      .from(schema.recipes)
      .where(eq(schema.recipes.id, created.id));
    expect(row!.mainImageId).toBeNull();
  });

  it("adds a batch atomically and makes its first image main", async () => {
    const created = await caller.recipes.create(doc({}));
    const [valid] = await db
      .insert(schema.blobs)
      .values(uniqueBlob())
      .returning();
    const [invalid] = await db
      .insert(schema.blobs)
      .values(uniqueBlob({ mime: "video/mp4" }))
      .returning();

    await expect(
      caller.recipes.addImages({
        id: created.id,
        blobIds: [valid!.id, invalid!.id],
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    let images = await db
      .select()
      .from(schema.recipeImages)
      .where(eq(schema.recipeImages.recipeId, created.id));
    expect(images).toHaveLength(0);

    const [second] = await db
      .insert(schema.blobs)
      .values(uniqueBlob())
      .returning();
    const result = await caller.recipes.addImages({
      id: created.id,
      blobIds: [valid!.id, second!.id],
    });
    expect(result.images.map((image) => image.position)).toEqual([0, 1]);
    const [recipe] = await db
      .select({
        mainImageId: schema.recipes.mainImageId,
        version: schema.recipes.version,
      })
      .from(schema.recipes)
      .where(eq(schema.recipes.id, created.id));
    expect(recipe).toEqual({ mainImageId: result.images[0]!.id, version: 2 });

    images = await db
      .select()
      .from(schema.recipeImages)
      .where(eq(schema.recipeImages.recipeId, created.id));
    expect(images).toHaveLength(2);
  });
});
