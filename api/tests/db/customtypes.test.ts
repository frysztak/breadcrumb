import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { eq, sql, type SQL } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { index, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { fileURLToPath } from "node:url";
import type { Pool } from "pg";

import { cosineDistance, halfvec, tsMatch, tsvector } from "../../src/db/types.js";
import * as schema from "../../src/db/schema/index.js";


/**
 * T15.3 proof: the full-text + vector stack against the pinned vchord-postgres
 * image. Starts a throwaway container, applies the real extensions migration
 * (0000), creates a throwaway fixture table, exercises the generated tsvector
 * column, the halfvec(1024) column, @@ matching, <=> ordering and the
 * vchordrq index, then drops the fixture and the container.
 *
 * The fixture table is deliberately NOT a migration — it exists only for the
 * lifetime of this test (created here, dropped in afterAll) so the migration
 * chain stays clean. The CREATE TABLE/INDEX statements below are exactly what
 * `drizzle-kit generate` emitted for the table def above them (verified
 * 2026-08-05); the real tables land in the next Foundation task, and this
 * test will be rewritten to point at them.
 *
 * client.ts is imported dynamically inside beforeAll because it parses the
 * Zod boot config at module load and needs DATABASE_URL to point at the
 * container, which does not exist until the container has started.
 */

const DIMENSIONS = 1024;

/** One-hot vector with weight on dims a and b — enough to order by cosine. */
function vector(a: number, b: number): string {
  const v = new Array<number>(DIMENSIONS).fill(0);
  v[0] = a;
  v[1] = b;
  return `[${v.join(",")}]`;
}

// Throwaway fixture: the table definition Drizzle queries against, and the
// DDL that creates it on the container (see header comment for provenance).
const proofCustomTypes = pgTable(
  "proof_custom_types",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    title: text("title").notNull(),
    searchTsv: tsvector("search_tsv").generatedAlwaysAs(
      sql`to_tsvector('simple', immutable_unaccent(title))`,
    ),
    embedding: halfvec("embedding", { dimensions: DIMENSIONS }),
  },
  (table) => [
    index("proof_custom_types_embedding_vchordrq_idx")
      .using("vchordrq", sql`${table.embedding} halfvec_cosine_ops`)
      .with({ options: "'residual_quantization = true'" }),
  ],
);

const CREATE_PROOF_TABLE_SQL = `
CREATE TABLE "proof_custom_types" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"search_tsv" "tsvector" GENERATED ALWAYS AS (to_tsvector('simple', immutable_unaccent(title))) STORED,
	"embedding" halfvec(1024)
);
`;

const CREATE_PROOF_INDEX_SQL = `
CREATE INDEX "proof_custom_types_embedding_vchordrq_idx" ON "proof_custom_types" USING vchordrq ("embedding" halfvec_cosine_ops) WITH (options='residual_quantization = true');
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

    await db.execute(sql.raw(CREATE_PROOF_TABLE_SQL));
    await db.execute(sql.raw(CREATE_PROOF_INDEX_SQL));
  },
  180_000,
);

afterAll(async () => {
  await db.execute(sql`DROP TABLE IF EXISTS ${proofCustomTypes}`);
  await pool.end();
  await container.stop();
}, 60_000);

describe("custom column types on vchord-postgres (T15.3)", () => {
  it("applies the extensions migration", async () => {
    const { rows } = await db.execute(sql`
      SELECT extname FROM pg_extension
      WHERE extname IN ('vector', 'vchord', 'pg_trgm', 'unaccent', 'citext')
      ORDER BY extname
    `);
    expect(rows.map((r) => r.extname)).toEqual([
      "citext",
      "pg_trgm",
      "unaccent",
      "vchord",
      "vector",
    ]);
  });

  it("stores a generated tsvector column and recomputes it on update", async () => {
    const [inserted] = await db
      .insert(proofCustomTypes)
      .values({ title: "Pancakes with Maple Syrup" })
      .returning({ id: proofCustomTypes.id });

    const [row] = await db
      .select({ tsv: proofCustomTypes.searchTsv })
      .from(proofCustomTypes)
      .where(eq(proofCustomTypes.id, inserted.id));
    // 'simple' config lowercases but does not stem — lexemes are the whole
    // words.
    expect(row.tsv).toContain("'pancakes'");
    expect(row.tsv).toContain("'maple'");

    await db
      .update(proofCustomTypes)
      .set({ title: "Buckwheat Pancakes" })
      .where(eq(proofCustomTypes.id, inserted.id));

    const [updated] = await db
      .select({ tsv: proofCustomTypes.searchTsv })
      .from(proofCustomTypes)
      .where(eq(proofCustomTypes.id, inserted.id));
    expect(updated.tsv).toContain("'buckwheat'");
    expect(updated.tsv).not.toContain("'maple'");
  });

  it("matches accent-insensitively through @@ (immutable_unaccent)", async () => {
    await db
      .insert(proofCustomTypes)
      .values({ title: "Łazanki z kapustą" });

    const hits = await db
      .select({ title: proofCustomTypes.title })
      .from(proofCustomTypes)
      .where(tsMatch(proofCustomTypes.searchTsv, "lazanki"));
    expect(hits.map((r) => r.title)).toContain("Łazanki z kapustą");

    const misses = await db
      .select({ title: proofCustomTypes.title })
      .from(proofCustomTypes)
      .where(tsMatch(proofCustomTypes.searchTsv, "pizza"));
    expect(misses).toHaveLength(0);
  });

  it("orders halfvec rows by cosine distance with <=>", async () => {
    const nearest = vector(1, 0);
    const middle = vector(Math.SQRT1_2, Math.SQRT1_2);
    const farthest = vector(0, 1);
    await db.insert(proofCustomTypes).values([
      { title: "middle", embedding: middle },
      { title: "farthest", embedding: farthest },
      { title: "nearest", embedding: nearest },
    ]);

    const rows = await db
      .select({ title: proofCustomTypes.title })
      .from(proofCustomTypes)
      .where(sql`${proofCustomTypes.embedding as unknown as SQL} IS NOT NULL`)
      .orderBy(cosineDistance(proofCustomTypes.embedding, nearest));
    expect(rows.map((r) => r.title)).toEqual([
      "nearest",
      "middle",
      "farthest",
    ]);
  });

  it("uses the vchordrq index for <=> ordering (EXPLAIN)", async () => {
    const plan = await db.transaction(async (tx) => {
      // Force the planner off seqscan so the ordered <=> query must take an
      // index; both statements share the transaction's connection.
      await tx.execute(sql`SET enable_seqscan = off`);
      const result = await tx.execute(sql`
        EXPLAIN (FORMAT JSON)
        SELECT "id" FROM ${proofCustomTypes}
        ORDER BY ${proofCustomTypes.embedding} <=> ${vector(1, 0)}::halfvec
        LIMIT 5
      `);
      return JSON.stringify(result.rows[0]);
    });

    expect(plan).toContain("Index Scan");
    expect(plan).toContain("proof_custom_types_embedding_vchordrq_idx");
  });
});
