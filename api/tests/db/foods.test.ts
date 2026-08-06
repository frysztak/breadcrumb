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
 * breadcrumb-raz.6 acceptance: the food layer + closed unit table land with
 * migration 0001. Starts a throwaway vchord-postgres container, applies the
 * real migration chain, and verifies:
 *
 *  - all five tables + the trgm/vchordrq indexes exist (T8 step 3)
 *  - canonical_key is unique per language, not globally
 *  - deleting a food cascades aliases, nutrition, measures
 *  - an ingredient_line-style FK resolves against units(code)
 *
 * ingredient_lines itself is created in breadcrumb-raz.5; this test proves the
 * units.code PK is FK-addressable with a throwaway fixture table (same pattern
 * as customtypes.test.ts).
 */

const CREATE_PROOF_LINE_SQL = `
CREATE TABLE "proof_ingredient_line" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "unit" text REFERENCES "units"("code")
);
`;

let container: StartedPostgreSqlContainer;
let db: NodePgDatabase<typeof schema>;
let pool: Pool;

beforeAll(
  async () => {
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

    await db.execute(sql.raw(CREATE_PROOF_LINE_SQL));
  },
  180_000,
);

afterAll(async () => {
  await db.execute(sql`DROP TABLE IF EXISTS proof_ingredient_line`);
  await pool.end();
  await container.stop();
}, 60_000);

describe("food layer schema (breadcrumb-raz.6)", () => {
  it("creates the five tables with the trgm and vchordrq indexes", async () => {
    const tables = await db.execute(sql`
      SELECT tablename FROM pg_tables
      WHERE schemaname = 'public'
        AND tablename IN ('foods', 'food_aliases', 'food_nutrition',
                          'food_measures', 'units')
      ORDER BY tablename
    `);
    expect(tables.rows.map((r) => r.tablename)).toEqual([
      "food_aliases",
      "food_measures",
      "food_nutrition",
      "foods",
      "units",
    ]);

    const indexes = await db.execute(sql`
      SELECT indexname, indexdef FROM pg_indexes
      WHERE schemaname = 'public'
        AND indexname IN ('foods_canonical_key_trgm_idx',
                          'foods_display_name_trgm_idx',
                          'food_aliases_name_trgm_idx',
                          'foods_embedding_vchordrq_idx')
      ORDER BY indexname
    `);
    const defs = indexes.rows.map((r) => r.indexdef).join("\n");
    expect(defs).toContain("USING gin (canonical_key gin_trgm_ops)");
    expect(defs).toContain("USING gin (display_name gin_trgm_ops)");
    expect(defs).toContain("USING gin (name gin_trgm_ops)");
    expect(defs).toContain(
      "USING vchordrq (embedding halfvec_cosine_ops) WITH (options='residual_quantization = true')",
    );
  });

  it("allows the same canonical_key in different languages, rejects same key + same language", async () => {
    await db.insert(schema.foods).values([
      { canonicalKey: "mleko", language: "pl", displayName: "mleko" },
      { canonicalKey: "milk", language: "en", displayName: "milk" },
    ]);

    await expect(
      Promise.resolve(
        db.insert(schema.foods).values({
          canonicalKey: "mleko",
          language: "pl",
          displayName: "duplicate",
        }),
      ),
    ).rejects.toMatchObject({ cause: { message: expect.stringMatching(/duplicate key/) } });
  });

  it("cascades delete from foods to aliases, nutrition and measures", async () => {
    const [food] = await db
      .insert(schema.foods)
      .values({ canonicalKey: "masło", language: "pl", displayName: "masło" })
      .returning({ id: schema.foods.id });

    await db.insert(schema.foodAliases).values({
      foodId: food.id,
      name: "butter",
      source: "user",
    });
    await db.insert(schema.foodNutrition).values({
      foodId: food.id,
      source: "openfoodfacts",
      per100: "100",
      kcal: "717",
    });
    await db.insert(schema.foodMeasures).values({
      foodId: food.id,
      kind: "package",
      label: "200 g",
      grams: "200",
      source: "user",
    });

    await db.delete(schema.foods).where(eq(schema.foods.id, food.id));

    const orphans = await Promise.all([
      db
        .select()
        .from(schema.foodAliases)
        .where(eq(schema.foodAliases.foodId, food.id)),
      db
        .select()
        .from(schema.foodNutrition)
        .where(eq(schema.foodNutrition.foodId, food.id)),
      db
        .select()
        .from(schema.foodMeasures)
        .where(eq(schema.foodMeasures.foodId, food.id)),
    ]);
    expect(orphans).toEqual([[], [], []]);
  });

  it("resolves an ingredient_line-style FK against units(code)", async () => {
    await db.insert(schema.units).values({
      code: "g",
      language: "en",
      kind: "mass",
      toBase: "1",
      displayName: "gram",
    });

    const { rows } = await db.execute(sql`
      INSERT INTO proof_ingredient_line (unit) VALUES ('g')
      RETURNING unit
    `);
    expect(rows).toEqual([{ unit: "g" }]);

    await expect(
      Promise.resolve(
        db.execute(sql`INSERT INTO proof_ingredient_line (unit) VALUES ('cups')`),
      ),
    ).rejects.toMatchObject({
      cause: { message: expect.stringMatching(/violates foreign key constraint/) },
    });
  });
});
