import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { PostgreSqlContainer } from "@testcontainers/postgresql";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as schema from "../../../src/db/schema/index.js";

// breadcrumb-raz.20 acceptance, cascade side. Every branch gets a test; LLM
// branches replay recorded fixtures (T13). Fixed UUIDs let the fixtures
// reference candidate foods by id.
//
//   a1 twaróg (pl)     a2 cebula (pl)     a3 cream cheese (en)
//   a4 cottage cheese  a5 onion (en)      a6 tomato (en)
let container: StartedPostgreSqlContainer;
let db: NodePgDatabase<typeof schema>;
let pool: Pool;

let foods: (typeof import("../../../src/db/schema/index.js"))["foods"];
let foodAliases: (typeof import("../../../src/db/schema/index.js"))["foodAliases"];
let matchFood: (typeof import("../../../src/domain/foods/match.js"))["matchFood"];
let matchCounters: (typeof import("../../../src/domain/foods/match.js"))["matchCounters"];
let resetMatchCounters: (typeof import("../../../src/domain/foods/match.js"))["resetMatchCounters"];
let ReplayClient: (typeof import("../../helpers/ai-fixtures.js"))["ReplayClient"];
let FailClosedProvider: (typeof import("../../helpers/ai-fixtures.js"))["FailClosedProvider"];

const ID = (n: number) => `aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa${n}`;
const TWAROG = ID(1);
const CEBULA = ID(2);
const CREAM_CHEESE = ID(3);
const COTTAGE_CHEESE = ID(4);
const ONION = ID(5);
const TOMATO = ID(6);
const KETCHUP = ID(7);

/** 1024-dim synthetic vector; dim 0 carries the signal, the rest is a base. */
function vec(dim0: number, base = 0.1): number[] {
  const a = new Array<number>(1024).fill(base);
  a[0] = dim0;
  return a;
}
const VEC = (v: number[]) => `[${v.join(",")}]`;

function fixture(path: string): unknown[] {
  return JSON.parse(
    readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8"),
  );
}

beforeAll(async () => {
  process.env.MODEL_CHEAP = "fixture-cheap";
  delete process.env.MODEL_EXTRACTION;
  delete process.env.EMBEDDING_MODEL;

  container = await new PostgreSqlContainer(
    "tensorchord/vchord-postgres:pg18-v1.1.1",
  ).start();
  process.env.DATABASE_URL = container.getConnectionUri();

  ({ db, pool } = await import("../../../src/db/client.js"));
  await migrate(db, {
    migrationsFolder: fileURLToPath(
      new URL("../../../src/db/migrations", import.meta.url),
    ),
  });

  const schema = await import("../../../src/db/schema/index.js");
  foods = schema.foods;
  foodAliases = schema.foodAliases;
  const match = await import("../../../src/domain/foods/match.js");
  matchFood = match.matchFood;
  matchCounters = match.matchCounters;
  resetMatchCounters = match.resetMatchCounters;
  const helpers = await import("../../helpers/ai-fixtures.js");
  ReplayClient = helpers.ReplayClient;
  FailClosedProvider = helpers.FailClosedProvider;
}, 180_000);

afterAll(async () => {
  await pool.end();
  await container.stop();
});

beforeEach(async () => {
  await db.delete(foods); // cascades aliases
  resetMatchCounters();
});

async function seedFood(
  id: string,
  canonicalKey: string,
  language: string,
  displayName: string,
  embedding?: string,
) {
  await db
    .insert(foods)
    .values({ id, canonicalKey, language, displayName, embedding });
}

async function seedAlias(foodId: string, name: string) {
  await db.insert(foodAliases).values({ foodId, name, source: "user" });
}

function opts(overrides: Record<string, unknown> = {}) {
  return {
    rawFoodString: "",
    recipeLanguage: "en",
    tx: db as never,
    ...overrides,
  };
}

describe("step 2 — exact / alias", () => {
  it("matches an exact display_name with via:'exact' and no LLM call", async () => {
    await seedFood(TWAROG, "twarog", "pl", "Twaróg");
    const out = await matchFood(
      opts({
        rawFoodString: "twaróg",
        recipeLanguage: "pl",
        provider: new FailClosedProvider(),
      }) as never,
    );
    expect(out).toEqual({
      foodId: TWAROG,
      matchState: "matched",
      via: "exact",
    });
    expect(matchCounters.exact).toBe(1);
    expect(matchCounters.llm).toBe(0);
  });

  it("matches a canonical_key exactly (case-insensitive)", async () => {
    await seedFood(TOMATO, "tomato", "en", "Tomato");
    const out = await matchFood(opts({ rawFoodString: "TOMATO" }) as never);
    expect(out.via).toBe("exact");
  });

  it("matches a display_name with punctuation via the SQL-side normalisation", async () => {
    // norm strips punctuation (comma -> space) but the stored display name
    // keeps it; the exact step must normalise BOTH sides.
    await seedFood(TOMATO, "coconut shredded", "en", "coconut, shredded");
    const out = await matchFood(
      opts({ rawFoodString: "coconut, shredded" }) as never,
    );
    expect(out).toEqual({
      foodId: TOMATO,
      matchState: "matched",
      via: "exact",
    });
  });

  it("matches an alias with via:'alias'", async () => {
    await seedFood(TOMATO, "tomato", "en", "Tomato");
    await seedAlias(TOMATO, "pomodoro");
    const out = await matchFood(opts({ rawFoodString: "Pomodoro" }) as never);
    expect(out).toEqual({
      foodId: TOMATO,
      matchState: "matched",
      via: "alias",
    });
    expect(matchCounters.alias).toBe(1);
  });
});

describe("step 3 — trigram", () => {
  it("accepts above the threshold without an LLM call", async () => {
    await seedFood(TOMATO, "pumpkin seeds", "en", "pumpkin seeds");
    // Singular/plural near-miss: word_similarity("pumpkin seeds", "pumpkin
    // seed") ~ 0.92 — above the 0.85 accept threshold.
    const out = await matchFood(
      opts({
        rawFoodString: "pumpkin seed",
        provider: new FailClosedProvider(),
      }) as never,
    );
    expect(out).toEqual({
      foodId: TOMATO,
      matchState: "matched",
      via: "trigram",
    });
    expect(matchCounters.trigram).toBe(1);
  });

  it("does not treat a differently-modified food as an LLM candidate", async () => {
    await seedFood(TOMATO, "papryka wedzona", "pl", "papryka wędzona");
    const out = await matchFood(
      opts({
        rawFoodString: "papryki ostrej",
        recipeLanguage: "pl",
        embeddingsEnabled: false,
        provider: new FailClosedProvider(),
      }) as never,
    );
    expect(out).toEqual({ foodId: null, matchState: "unmatched", via: "none" });
  });
});

describe("step 4 — vector (embeddings on)", () => {
  it('matches "twarożek" to "twaróg" via the vector step', async () => {
    await seedFood(TWAROG, "twarog", "pl", "Twaróg", VEC(vec(1.0)));
    await seedFood(CEBULA, "cebula", "pl", "Cebula", VEC(vec(-1.0, -0.1)));
    const out = await matchFood(
      opts({
        rawFoodString: "twarożek",
        recipeLanguage: "pl",
        embeddingsEnabled: true,
        // The input's embedding is close to twaróg's and far from cebula's.
        embedInput: async () => [vec(0.95)],
        provider: new FailClosedProvider(),
      }) as never,
    );
    expect(out).toEqual({
      foodId: TWAROG,
      matchState: "matched",
      via: "vector",
    });
    expect(matchCounters.vector).toBe(1);
    // Trigram alone sits in the LLM band (0.4) — the vector step is what
    // resolved it, not a fuzzy text match.
    expect(matchCounters.trigram).toBe(0);
  });

  it("degrades (never crashes) when embedInput throws — e.g. budget exhausted", async () => {
    await seedFood(TWAROG, "twarog", "pl", "Twaróg", VEC(vec(1.0)));
    const out = await matchFood(
      opts({
        rawFoodString: "twarożek",
        recipeLanguage: "pl",
        embeddingsEnabled: true,
        embedInput: async () => {
          throw new Error("embedding endpoint down");
        },
        provider: new ReplayClient(
          fixture("../../fixtures/ai/disambiguate-pick-twarog.json") as never,
        ),
      }) as never,
    );
    // Vector step skipped -> LLM band -> fixture picks twaróg.
    expect(out).toEqual({ foodId: TWAROG, matchState: "matched", via: "llm" });
  });
});

describe("step 5 — LLM disambiguation", () => {
  it("resolves an ambiguous ingredient with recipe context (cheesecake -> cream cheese)", async () => {
    await seedFood(CREAM_CHEESE, "cream cheese", "en", "cream cheese");
    await seedFood(COTTAGE_CHEESE, "cottage cheese", "en", "cottage cheese");
    const out = await matchFood(
      opts({
        rawFoodString: "cheese",
        recipeContext: "New York Cheesecake",
        embeddingsEnabled: false,
        provider: new ReplayClient(
          fixture(
            "../../fixtures/ai/disambiguate-pick-cream-cheese.json",
          ) as never,
        ),
      }) as never,
    );
    expect(out).toEqual({
      foodId: CREAM_CHEESE,
      matchState: "matched",
      via: "llm",
    });
  });

  it("rejects a hallucinated foodId (not in the candidate list)", async () => {
    await seedFood(CREAM_CHEESE, "cream cheese", "en", "cream cheese");
    const out = await matchFood(
      opts({
        rawFoodString: "cheese",
        recipeContext: "pizza",
        embeddingsEnabled: false,
        provider: new ReplayClient(
          fixture("../../fixtures/ai/disambiguate-hallucinated.json") as never,
        ),
      }) as never,
    );
    expect(out).toEqual({ foodId: null, matchState: "unmatched", via: "none" });
  });

  it("falls back to unmatched when the model never produces a valid decision", async () => {
    await seedFood(CREAM_CHEESE, "cream cheese", "en", "cream cheese");
    const out = await matchFood(
      opts({
        rawFoodString: "cheese",
        recipeContext: "pizza",
        embeddingsEnabled: false,
        provider: new ReplayClient(
          fixture("../../fixtures/ai/disambiguate-invalid.json") as never,
        ),
      }) as never,
    );
    expect(out).toEqual({ foodId: null, matchState: "unmatched", via: "none" });
  });

  it("runs 1->2->3->5 when embeddings are off and still returns a result", async () => {
    await seedFood(TWAROG, "twarog", "pl", "Twaróg");
    const out = await matchFood(
      opts({
        rawFoodString: "twarożek",
        recipeLanguage: "pl",
        embeddingsEnabled: false, // EMBEDDING_MODEL unset in this process too
        provider: new ReplayClient(
          fixture("../../fixtures/ai/disambiguate-pick-twarog.json") as never,
        ),
      }) as never,
    );
    // Trigram is 0.4 (LLM band), so the LLM step adjudicates -> twaróg.
    expect(out).toEqual({ foodId: TWAROG, matchState: "matched", via: "llm" });
  });
});

describe("step 6 — lazy create", () => {
  it("creates a food when the LLM says new_food, in the recipe's language", async () => {
    await seedFood(CREAM_CHEESE, "cream cheese", "en", "cream cheese");
    await seedFood(COTTAGE_CHEESE, "cottage cheese", "en", "cottage cheese");
    const out = await matchFood(
      opts({
        rawFoodString: "cheese",
        recipeLanguage: "en",
        recipeContext: "sos serowy",
        embeddingsEnabled: false,
        provider: new ReplayClient(
          fixture("../../fixtures/ai/disambiguate-new-food.json") as never,
        ),
      }) as never,
    );
    expect(out.matchState).toBe("matched");
    expect(out.via).toBe("created");
    expect(matchCounters.created).toBe(1);

    const [created] = await db
      .select()
      .from(foods)
      .where(eq(foods.id, out.foodId!));
    expect(created).toMatchObject({
      displayName: "Ketchup pomidorowy",
      canonicalKey: "ketchup pomidorowy", // normalised
      language: "en", // recipe language, not the model's guess ("pl")
    });
  });

  it("reuses an existing food when new_food collides on canonical key and language", async () => {
    await seedFood(CREAM_CHEESE, "cream cheese", "en", "cream cheese");
    await seedFood(COTTAGE_CHEESE, "cottage cheese", "en", "cottage cheese");
    await seedFood(KETCHUP, "ketchup pomidorowy", "en", "Ketchup pomidorowy");

    const out = await matchFood(
      opts({
        rawFoodString: "cheese",
        recipeLanguage: "en",
        recipeContext: "sos serowy",
        embeddingsEnabled: false,
        provider: new ReplayClient(
          fixture("../../fixtures/ai/disambiguate-new-food.json") as never,
        ),
      }) as never,
    );

    expect(out).toEqual({
      foodId: KETCHUP,
      matchState: "matched",
      via: "llm",
    });
    const rows = await db
      .select({ id: foods.id })
      .from(foods)
      .where(eq(foods.canonicalKey, "ketchup pomidorowy"));
    expect(rows).toEqual([{ id: KETCHUP }]);
  });

  it("stays unmatched (never guesses) when new_food lacks a language and the recipe language is unknown", async () => {
    await seedFood(CREAM_CHEESE, "cream cheese", "en", "cream cheese");
    const out = await matchFood(
      opts({
        rawFoodString: "cheese",
        recipeLanguage: null, // undetected
        embeddingsEnabled: false,
        provider: new ReplayClient(
          fixture(
            "../../fixtures/ai/disambiguate-new-food-no-language.json",
          ) as never,
        ),
      }) as never,
    );
    expect(out).toEqual({ foodId: null, matchState: "unmatched", via: "none" });
  });
});

describe("language scoping + never guess", () => {
  it("never matches a food in another language (recipe pl, only English onion exists)", async () => {
    await seedFood(ONION, "onion", "en", "onion", VEC(vec(0.9)));
    const out = await matchFood(
      opts({
        rawFoodString: "onion",
        recipeLanguage: "pl",
        embeddingsEnabled: true,
        embedInput: async () => [vec(0.9)], // closest vector is the EN onion
      }) as never,
    );
    expect(out).toEqual({ foodId: null, matchState: "unmatched", via: "none" });
  });

  it("returns unmatched below threshold — never a guess", async () => {
    await seedFood(CREAM_CHEESE, "cream cheese", "en", "cream cheese");
    const out = await matchFood(opts({ rawFoodString: "zzzzqqqq" }) as never);
    expect(out).toEqual({ foodId: null, matchState: "unmatched", via: "none" });
    expect(matchCounters.none).toBe(1);
  });

  it("works inside a caller transaction (writes stay in tx)", async () => {
    const out = await db.transaction(async (tx) => {
      await tx.insert(foods).values({
        id: TOMATO,
        canonicalKey: "tomato",
        language: "en",
        displayName: "Tomato",
      });
      return matchFood(
        opts({ rawFoodString: "Tomato", tx: tx as never }) as never,
      );
    });
    expect(out).toEqual({
      foodId: TOMATO,
      matchState: "matched",
      via: "exact",
    });
  });
});
