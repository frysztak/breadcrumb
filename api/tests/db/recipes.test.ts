import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { fileURLToPath } from "node:url";
import type { Pool } from "pg";

import * as schema from "../../src/db/schema/index.js";

/**
 * breadcrumb-raz.5 acceptance: recipe domain tables land with migration 0003.
 * Starts a throwaway vchord-postgres container, applies the real migration
 * chain, and verifies:
 *
 *  - every table exists with the stated constraints, including the circular
 *    recipes.main_image_id -> recipe_images FK (emitted as a follow-up ALTER)
 *  - sources.normalised_url is unique only when NOT NULL
 *  - deleting a recipe cascades ingredient_lines, steps, recipe_images,
 *    recipe_tags, comments
 *  - an ingredient_line with both quantities NULL is legal ("to taste")
 *  - search_tsv is a populated generated tsvector after insert
 */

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

async function insertRecipe(
  overrides: Partial<typeof schema.recipes.$inferInsert> = {},
) {
  const [row] = await db
    .insert(schema.recipes)
    .values({ title: "Rosół", ...overrides })
    .returning({ id: schema.recipes.id });
  return row;
}

describe("recipe domain schema (breadcrumb-raz.5)", () => {
  it("creates every table with the stated constraints", async () => {
    const tables = await db.execute(sql`
      SELECT tablename FROM pg_tables
      WHERE schemaname = 'public'
        AND tablename IN ('recipes', 'ingredient_lines', 'steps',
                          'recipe_images', 'tags', 'recipe_tags',
                          'sources', 'comments')
      ORDER BY tablename
    `);
    expect(tables.rows.map((r) => r.tablename)).toEqual([
      "comments",
      "ingredient_lines",
      "recipe_images",
      "recipe_tags",
      "recipes",
      "sources",
      "steps",
      "tags",
    ]);

    // Circular FK present as a real constraint (added via ALTER after both
    // tables existed).
    const fk = await db.execute(sql`
      SELECT conname, pg_get_constraintdef(oid) AS def
      FROM pg_constraint
      WHERE conname = 'recipes_main_image_id_recipe_images_id_fk'
    `);
    expect(fk.rows).toHaveLength(1);
    expect(fk.rows[0].def).toContain("REFERENCES recipe_images(id)");

    // Partial unique index on sources.normalised_url.
    const srcIdx = await db.execute(sql`
      SELECT indexdef FROM pg_indexes
      WHERE schemaname = 'public'
        AND indexname = 'sources_normalised_url_unique'
    `);
    expect(srcIdx.rows[0].indexdef).toContain(
      "WHERE (normalised_url IS NOT NULL)",
    );

    // Partial active-recipes index and the search GIN index.
    const recipeIdx = await db.execute(sql`
      SELECT indexname FROM pg_indexes
      WHERE schemaname = 'public'
        AND indexname IN ('recipes_search_tsv_gin_idx',
                          'recipes_active_created_at_id_idx',
                          'recipes_created_at_id_idx',
                          'recipes_embedding_vchordrq_idx')
      ORDER BY indexname
    `);
    expect(recipeIdx.rows.map((r) => r.indexname)).toEqual([
      "recipes_active_created_at_id_idx",
      "recipes_created_at_id_idx",
      "recipes_embedding_vchordrq_idx",
      "recipes_search_tsv_gin_idx",
    ]);

    // recipe_tags composite PK.
    const rtPk = await db.execute(sql`
      SELECT conname FROM pg_constraint
      WHERE conname = 'recipe_tags_recipe_id_tag_id_pk'
    `);
    expect(rtPk.rows).toHaveLength(1);
  });

  it("populates search_tsv from title + notes on insert", async () => {
    const [row] = await db
      .insert(schema.recipes)
      .values({ title: "Rosół", notes: "polish chicken soup" })
      .returning({ searchTsv: schema.recipes.searchTsv });
    // to_tsvector('simple', ...) tokenises words; the generated value must be
    // a populated tsvector, not an empty one.
    const tsv = String(row.searchTsv);
    expect(tsv).toContain("ros");
    expect(tsv).toContain("polish");
  });

  it("allows an ingredient_line with both quantities NULL (to taste)", async () => {
    const recipe = await insertRecipe();
    await db.insert(schema.ingredientLines).values({
      recipeId: recipe.id,
      position: 0,
      quantityMin: null,
      quantityMax: null,
      rawText: "sól do smaku",
      matchState: "unmatched",
    });

    const rows = await db
      .select()
      .from(schema.ingredientLines)
      .where(eq(schema.ingredientLines.recipeId, recipe.id));
    expect(rows).toHaveLength(1);
    expect(rows[0].quantityMin).toBeNull();
    expect(rows[0].quantityMax).toBeNull();
    expect(rows[0].rawText).toBe("sól do smaku");
  });

  it("resolves the circular main_image_id FK", async () => {
    const recipe = await insertRecipe();
    const [blob] = await db
      .insert(schema.blobs)
      .values({
        sha256: "c".repeat(64),
        size: 1,
        mime: "image/jpeg",
        backendKey: "img/c",
      })
      .returning({ id: schema.blobs.id });
    const [img] = await db
      .insert(schema.recipeImages)
      .values({ recipeId: recipe.id, blobId: blob.id, position: 0 })
      .returning({ id: schema.recipeImages.id });

    await db
      .update(schema.recipes)
      .set({ mainImageId: img.id })
      .where(eq(schema.recipes.id, recipe.id));

    const [updated] = await db
      .select({ mainImageId: schema.recipes.mainImageId })
      .from(schema.recipes)
      .where(eq(schema.recipes.id, recipe.id));
    expect(updated.mainImageId).toBe(img.id);

    // Bogus image id must fail the FK, proving it is enforced.
    await expect(
      Promise.resolve(
        db
          .update(schema.recipes)
          .set({ mainImageId: crypto.randomUUID() })
          .where(eq(schema.recipes.id, recipe.id)),
      ),
    ).rejects.toMatchObject({
      cause: {
        message: expect.stringMatching(/violates foreign key constraint/),
      },
    });
  });

  it("rejects duplicate non-NULL normalised_url but allows NULL repeats", async () => {
    await db.insert(schema.sources).values({
      kind: "web",
      url: "https://example.com/one",
      normalisedUrl: "example.com/one",
    });

    await expect(
      Promise.resolve(
        db.insert(schema.sources).values({
          kind: "web",
          url: "https://example.com/two",
          normalisedUrl: "example.com/one",
        }),
      ),
    ).rejects.toMatchObject({
      cause: { message: expect.stringMatching(/duplicate key/) },
    });

    // Two sources with NULL normalised_url are fine (image/video, no URL).
    await db.insert(schema.sources).values({ kind: "image" });
    await db.insert(schema.sources).values({ kind: "video" });
    const nulls = await db
      .select()
      .from(schema.sources)
      .where(sql`${schema.sources.normalisedUrl} IS NULL`);
    expect(nulls).toHaveLength(2);
  });

  it("cascades ingredient_lines, steps, recipe_images, recipe_tags and comments on recipe delete", async () => {
    const recipe = await insertRecipe();
    const [tag] = await db
      .insert(schema.tags)
      .values({ name: "soups", normalisedName: "soups" })
      .returning({ id: schema.tags.id });

    await db.insert(schema.ingredientLines).values({
      recipeId: recipe.id,
      position: 0,
      quantityMin: "1",
      rawText: "1 cebula",
    });
    await db.insert(schema.steps).values({
      recipeId: recipe.id,
      position: 0,
      text: "Pokroić cebulę.",
    });
    const [blob] = await db
      .insert(schema.blobs)
      .values({
        sha256: "d".repeat(64),
        size: 1,
        mime: "image/jpeg",
        backendKey: "img/d",
      })
      .returning({ id: schema.blobs.id });
    await db.insert(schema.recipeImages).values({
      recipeId: recipe.id,
      blobId: blob.id,
      position: 0,
    });
    await db
      .insert(schema.recipeTags)
      .values({ recipeId: recipe.id, tagId: tag.id });
    await db.insert(schema.comments).values({
      recipeId: recipe.id,
      userId: (
        await db
          .insert(schema.users)
          .values({
            email: "taster@example.com",
            passwordHash: "h",
            displayName: "T",
          })
          .returning({ id: schema.users.id })
      )[0].id,
      body: "pyszny",
    });

    await db.delete(schema.recipes).where(eq(schema.recipes.id, recipe.id));

    const orphans = await Promise.all([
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
    expect(orphans).toEqual([[], [], [], [], []]);
  });
});
