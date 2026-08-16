import { readFile } from "node:fs/promises";

import { beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import * as schema from "../../src/db/schema/index.js";
import { useRollback, useTestDb, type Db } from "../harness/db.js";

/**
 * Migration 0017 (raz.17 review HIGH): the tag fold moved NFD -> NFKD in
 * domain/tags/normalise.ts, but rows written before the change keep the old
 * fold. The migration recomputes every normalised_name and reconciles the
 * duplicates that exposes (merge recipe_tags links into the smallest id,
 * delete the rest). The harness boots the migration on an EMPTY database,
 * so this test simulates pre-0017 rows and re-applies the migration's
 * statements (idempotent) inside the per-test transaction.
 */

useRollback();

const MIGRATION_URL = new URL(
  "../../src/db/migrations/0017_tag_normalised_name_nfkd_backfill.sql",
  import.meta.url,
);

let db: Db;
let makeRecipe: (typeof import("../harness/factories.js"))["makeRecipe"];

beforeAll(async () => {
  ({ db } = await useTestDb());
  ({ makeRecipe } = await import("../harness/factories.js"));
}, 180_000);

async function applyBackfill(): Promise<void> {
  const file = await readFile(MIGRATION_URL, "utf8");
  for (const chunk of file.split("--> statement-breakpoint")) {
    const statement = chunk.trim();
    if (statement === "") continue;
    await db.execute(sql.raw(statement));
  }
}

describe("0017 tag normalised_name NFKD backfill", () => {
  it("recomputes old NFD folds to NFKD and reconciles duplicates", async () => {
    // Pre-0017 rows: NFD does not decompose ligatures, so 'ﬁlet' and 'ﬃsh'
    // stored themselves as the fold. 'filet' is the NFKD twin of 'ﬁlet' —
    // the recompute collides the two into one key.
    const [lig] = await db
      .insert(schema.tags)
      .values({ name: "ﬁlet", normalisedName: "ﬁlet" })
      .returning();
    const [plain] = await db
      .insert(schema.tags)
      .values({ name: "filet", normalisedName: "filet" })
      .returning();
    const [solo] = await db
      .insert(schema.tags)
      .values({ name: "ﬃsh", normalisedName: "ﬃsh" })
      .returning();
    const [breakfast] = await db
      .insert(schema.tags)
      .values({ name: "Śniadanie", normalisedName: "sniadanie" })
      .returning();
    const recipe = await makeRecipe(db);
    await db.insert(schema.recipeTags).values([
      { recipeId: recipe.id, tagId: lig!.id },
      { recipeId: recipe.id, tagId: plain!.id },
      { recipeId: recipe.id, tagId: solo!.id },
      { recipeId: recipe.id, tagId: breakfast!.id },
    ]);

    await applyBackfill();

    const rows = await db.select().from(schema.tags);
    expect(rows).toHaveLength(3); // 'ﬁlet'+'filet' merged into one.

    const byName = new Map(rows.map((r) => [r.name, r]));
    // The ligature twin pair folded to one row under the NFKD key.
    const survivor = byName.get("ﬁlet") ?? byName.get("filet");
    expect(survivor).toMatchObject({ normalisedName: "filet" });
    // Solo ligature recomputed, no duplicate to merge.
    expect(byName.get("ﬃsh")).toMatchObject({ normalisedName: "ffish" });
    // Already-correct rows untouched.
    expect(byName.get("Śniadanie")).toMatchObject({
      normalisedName: "sniadanie",
    });

    // All links now point at the surviving rows.
    const links = await db
      .select({ tagId: schema.recipeTags.tagId })
      .from(schema.recipeTags)
      .where(eq(schema.recipeTags.recipeId, recipe.id));
    expect(new Set(links.map((l) => l.tagId))).toEqual(
      new Set([survivor!.id, solo!.id, breakfast!.id]),
    );

    // The unique index was re-armed by the migration.
    const index = await db.execute(sql`
      select indexname from pg_indexes
      where indexname = 'tags_normalised_name_unique'
    `);
    expect(index.rows).toHaveLength(1);
  });
});
