import { beforeAll, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import * as schema from "../../src/db/schema/index.js";
import { useRollback, useTestDb, type Db } from "../harness/db.js";

/**
 * breadcrumb-raz.21 acceptance: foods.search returns ranked results for a
 * 3-character prefix in under 50ms on a 5k-food table. Real Postgres (the
 * shared vchord container), real trgm GIN indexes (incl. the unaccented
 * expression index from migration 0005), ANALYZE'd stats — the only honest
 * way to measure an indexed similarity query (T13).
 *
 * Corpus: 50 realistic Polish food bases x 25 qualifiers = 1250 distinct
 * names, repeated to 5000 rows (duplicate display names are normal). Only
 * the ~200 twaróg/twarożek rows start with "twa" (~4% selectivity) — the
 * prefix must rank the twar* family above the noise, exactly like the
 * picker's as-you-type flow.
 *
 * The 50ms budget is the SERVER query (the issue's wording: "keep the
 * server query under ~50ms with the trgm index"), measured as EXPLAIN
 * ANALYZE's Execution Time — the scan + sort + usage-count subqueries,
 * nothing else. Timing the tRPC round trip from the client flakes hard when
 * the other 21 test files boot containers in parallel on the same machine
 * (median ~108ms under contention, ~15ms in isolation) while the server
 * time stays flat. The plan is not forced onto the index: at 5k rows and
 * 4% selectivity the planner may honestly prefer a seq scan (~27ms
 * measured; the index plan is a few ms) — the budget is the contract.
 *
 * Kept in its own file so the 5k-row seed does not slow the functional
 * suite.
 */

// The exact SQL the search procedure runs (foods.ts search, keep in sync):
// the single indexable unaccented pg_trgm operator + primary-direction
// ranking with a name/id tie-break (review finding raz.21 #2/#8).
const SEARCH_SQL = `
  select "id", "display_name", "language", "data_state", (
    select count(*)::int from "ingredient_lines"
    where "ingredient_lines"."food_id" = "foods"."id"
  ) as usage_count
  from "foods"
  where immutable_unaccent("display_name") %> 'twa'
  order by word_similarity('twa', immutable_unaccent("display_name")) desc,
           "display_name", "id"
  limit 10
`;

useRollback();

type CallAs = typeof import("../harness/caller.js")["callAs"];

let db: Db;
let search: ReturnType<CallAs>["foods"]["search"];

beforeAll(async () => {
  ({ db } = await useTestDb());
  // callAs/factories pull in config.ts via appRouter — dynamic import after
  // the harness has set DATABASE_URL (harness.test.ts documents this).
  const { callAs } = await import("../harness/caller.js");
  const { makeUser } = await import("../harness/factories.js");
  const user = await makeUser(db);
  search = callAs(user, db).foods.search;
}, 180_000);

it("seeds 5k foods and searches a 3-char prefix in under 50ms", async () => {
  const BASES = [
    "twaróg", "twarożek", "ser", "mleko", "jogurt", "masło", "śmietana",
    "kefir", "maślanka", "jajko", "pomidor", "ogórek", "papryka",
    "cebula", "czosnek", "ziemniak", "marchewka", "pietruszka", "seler",
    "por", "kapusta", "kalafior", "brokuł", "sałata", "kurczak",
    "szynka", "boczek", "wołowina", "schab", "karkówka", "łosoś",
    "dorsz", "tuńczyk", "ryż", "kasza", "makaron", "płatki", "mąka",
    "chleb", "bułka", "cukier", "miód", "dżem", "orzechy", "migdały",
    "rodzynki", "czekolada", "kakao", "kawa", "herbata",
  ] as const;
  const MODS = [
    "wiejski", "chudy", "półtłusty", "tłusty", "naturalny", "grecki",
    "biały", "żółty", "czerwony", "malinowy", "kiszony", "mielony",
    "wędzony", "brązowy", "pełne", "owocowe", "górskie", "domowy",
    "świeży", "słodki", "gorzki", "ostry", "łagodny", "szybki",
    "drożdżowy",
  ] as const;
  const N = 5000;
  const rows = Array.from({ length: N }, (_, i) => ({
    canonicalKey: `key-${i}`,
    language: "pl" as const,
    displayName:
      `${BASES[i % BASES.length]} ${MODS[Math.floor(i / BASES.length) % MODS.length]}`,
    dataState: "missing" as const,
  }));
  // One multi-row INSERT (20k bind params, well under pg's 65k limit).
  await db.insert(schema.foods).values(rows);
  // Fresh stats so the planner picks like production.
  await db.execute(sql`ANALYZE foods`);

  // The procedure returns ranked results (functional contract).
  const { items } = await search({ q: "twa", limit: 10 });
  expect(items.length).toBe(10);
  // Every hit is from the twar* family (prefix matches score 1.0; other
  // foods share no trigrams and sit below the floor).
  for (const item of items) {
    expect(item.displayName.startsWith("twar")).toBe(true);
    expect(item.usageCount).toBeTypeOf("number");
  }

  // Server-side timing: median of 3 EXPLAIN ANALYZE runs.
  const planTimes: number[] = [];
  for (let i = 0; i < 3; i++) {
    const res = await db.execute(
      sql.raw(`explain (analyze, timing on) ${SEARCH_SQL}`),
    );
    const plan = (res.rows as { "QUERY PLAN": string }[])
      .map((r) => r["QUERY PLAN"])
      .join("\n");
    const match = /Execution Time: ([0-9.]+) ms/.exec(plan);
    if (match === null) {
      throw new Error(
        `EXPLAIN produced no Execution Time; last rows=${JSON.stringify(
          (res.rows as { "QUERY PLAN": string }[]).slice(-4),
        )}`,
      );
    }
    planTimes.push(Number(match[1]));
  }
  planTimes.sort((a, b) => a - b);
  // The acceptance budget.
  expect(planTimes[1]!).toBeLessThan(50);
});
