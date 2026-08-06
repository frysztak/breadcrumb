import { sql } from "drizzle-orm";
import { customType, type AnyPgColumn } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";

/**
 * Reusable Drizzle custom column types for the column kinds Postgres
 * extensions provide that Drizzle has no first-class type for (TECH_DESIGN
 * T4, proven at Foundation per T15.3):
 *
 * - `tsvector`   — pg_trgm/full-text search document type
 * - `halfvec(n)` — pgvector's half-precision vector type, indexed by vchordrq
 * - `citext`     — case-insensitive text (emails, tag/food normalisation)
 *
 * All three are round-tripped as plain strings: the pg driver has no parser
 * for them, and pgvector accepts the `[0.1,0.2,…]` text form for both bind
 * and result. The full-text and distance operators live behind the SQL
 * helpers below so call sites never hand-write the operator syntax.
 */

export const tsvector = customType<{ data: string; driverData: string }>({
  dataType() {
    return "tsvector";
  },
});

export const halfvec = customType<{
  data: string;
  driverData: string;
  config: { dimensions: number };
  configRequired: true;
}>({
  dataType(config) {
    return `halfvec(${config.dimensions})`;
  },
});

export const citext = customType<{ data: string; driverData: string }>({
  dataType() {
    return "citext";
  },
});

/**
 * Cosine distance `<=>` against a halfvec column, as a SQL fragment.
 * The bind parameter is cast to halfvec so the operator resolves regardless
 * of what the driver sends.
 */
export function cosineDistance(column: SQL | AnyPgColumn, vector: string): SQL {
  return sql`${column} <=> ${vector}::halfvec`;
}

/**
 * Full-text match `@@` against a tsvector column. Uses the same `simple`
 * config the generated `to_tsvector('simple', …)` columns are built with, so
 * queries and documents share a dictionary.
 */
export function tsMatch(column: SQL | AnyPgColumn, query: string): SQL {
  return sql`${column} @@ plainto_tsquery('simple', ${query})`;
}
