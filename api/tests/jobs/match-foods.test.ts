import type {
  AiProvider,
  ChatRequest,
  ChatResponse,
} from "../../src/ai/provider.js";
import * as schema from "../../src/db/schema/index.js";
import { asc, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { useRollback, useTestDb, type Db } from "../harness/db.js";
import { installGraphileWorkerSchema } from "../harness/queue.js";
import { ReplayClient, type FixtureEntry } from "../helpers/ai-fixtures.js";

useRollback();

const ID = (n: number) => `aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa${n}`;
const FLOUR = ID(1);
const CREAM_CHEESE = ID(2);
const COTTAGE_CHEESE = ID(3);
const TOMATO = ID(4);
const PUMPKIN_SEEDS = ID(5);

let db: Db;
let makeUser: (typeof import("../harness/factories.js"))["makeUser"];
let matchFoods: (typeof import("../../src/jobs/tasks/match-foods.js"))["matchFoods"];
let matchFoodsBatched: (typeof import("../../src/domain/foods/match.js"))["matchFoodsBatched"];
let countMatchVias: (typeof import("../../src/jobs/tasks/match-foods.js"))["countMatchVias"];
let buildRecipeContext: (typeof import("../../src/jobs/tasks/match-foods.js"))["buildRecipeContext"];

function chat(content: string): FixtureEntry {
  return {
    kind: "chat",
    request: { model: "fixture", messages: [] },
    response: {
      content,
      model: "fixture-cheap",
      promptTokens: 10,
      completionTokens: 10,
    },
  };
}

const existing = (line: number, candidateIndex: number) => ({
  line,
  decision: { decision: "existing", candidateIndex },
});

class CaptureProvider implements AiProvider {
  readonly calls: ChatRequest[] = [];
  constructor(private readonly response: ChatResponse) {}
  chat(request: ChatRequest): Promise<ChatResponse> {
    this.calls.push(request);
    return Promise.resolve(this.response);
  }
  embed(): Promise<never> {
    throw new Error("embed must not be called");
  }
}

const seedFood = (
  id: string,
  canonicalKey: string,
  language: string,
  displayName: string,
) =>
  db.insert(schema.foods).values({ id, canonicalKey, language, displayName });

async function fixture(foods: Array<string | null>) {
  const user = await makeUser(db, {
    email: `match-${crypto.randomUUID()}@example.com`,
  });
  const [recipe] = await db
    .insert(schema.recipes)
    .values({
      title: "New York Cheesecake",
      language: "en",
      importedByUserId: user.id,
    })
    .returning();
  const [tag] = await db
    .insert(schema.tags)
    .values({
      name: "dessert",
      normalisedName: `dessert-${crypto.randomUUID()}`,
    })
    .returning();
  await db
    .insert(schema.recipeTags)
    .values({ recipeId: recipe.id, tagId: tag.id });
  const [job] = await db
    .insert(schema.importJobs)
    .values({
      createdByUserId: user.id,
      inputKind: "text",
      readerText: "fixture",
      recipeId: recipe.id,
      status: "running",
      step: "match_foods",
      attempts: 1,
    })
    .returning();
  await db.insert(schema.ingredientLines).values(
    foods.map((foodText, position) => ({
      recipeId: recipe.id,
      position,
      rawText: foodText ?? "(unparsed line)",
      foodText,
      matchState: "unmatched" as const,
    })),
  );
  return { job, recipe };
}

const linesOf = (recipeId: string) =>
  db
    .select()
    .from(schema.ingredientLines)
    .where(eq(schema.ingredientLines.recipeId, recipeId))
    .orderBy(asc(schema.ingredientLines.position));

beforeAll(async () => {
  ({ db } = await useTestDb({ env: { MODEL_CHEAP: "fixture-cheap" } }));
  await installGraphileWorkerSchema();
  ({ makeUser } = await import("../harness/factories.js"));
  ({ matchFoods, countMatchVias, buildRecipeContext } =
    await import("../../src/jobs/tasks/match-foods.js"));
  ({ matchFoodsBatched } = await import("../../src/domain/foods/match.js"));
  // match_foods chains to suggest_tags; register the next step so the
  // enqueue inside chain() resolves (the real task since breadcrumb-2dn.21).
  await import("../../src/jobs/tasks/suggest-tags.js");
}, 180_000);

describe("batched food matching", () => {
  it("builds optional recipe context without punctuation-only output", () => {
    expect(buildRecipeContext("Bigos", [])).toBe("Bigos");
    expect(buildRecipeContext("Cheesecake", ["dessert", "bake"])).toBe(
      "Cheesecake — tags: dessert, bake",
    );
    expect(buildRecipeContext("", [])).toBeUndefined();
  });

  it("resolves deterministic lines and all unresolved lines in one model call", async () => {
    await seedFood(FLOUR, "flour", "en", "flour");
    await seedFood(TOMATO, "tomato", "en", "Tomato");
    await db.insert(schema.foodAliases).values({
      foodId: TOMATO,
      name: "pomodoro",
      source: "user",
    });
    await seedFood(PUMPKIN_SEEDS, "pumpkin seeds", "en", "pumpkin seeds");
    await seedFood(CREAM_CHEESE, "cream cheese", "en", "cream cheese");
    await seedFood(COTTAGE_CHEESE, "cottage cheese", "en", "cottage cheese");

    const results = await matchFoodsBatched(
      [
        { key: "exact", rawFoodString: "flour" },
        { key: "alias", rawFoodString: "Pomodoro" },
        { key: "trigram", rawFoodString: "pumpkin seed" },
        { key: "ambiguous", rawFoodString: "cheese" },
        { key: "missing", rawFoodString: "kurkumy" },
      ],
      {
        tx: db as never,
        recipeLanguage: "en",
        embeddingsEnabled: false,
        provider: new ReplayClient([
          chat(
            JSON.stringify({
              decisions: [
                existing(1, 1),
                {
                  line: 2,
                  decision: { decision: "suggest", names: ["turmeric"] },
                },
              ],
            }),
          ),
        ]),
      },
    );

    expect(results.map(({ key, result }) => [key, result.via])).toEqual([
      ["exact", "exact"],
      ["alias", "alias"],
      ["trigram", "trigram"],
      ["ambiguous", "llm"],
      ["missing", "none"],
    ]);
    expect(results[3]?.result.foodId).toBe(CREAM_CHEESE);
    expect(results[4]?.candidateFoodNames).toEqual(["turmeric"]);
    expect(countMatchVias(results)).toEqual({
      exact: 1,
      alias: 1,
      trigram: 1,
      vector: 0,
      llm: 1,
      created: 0,
      none: 1,
    });
  });

  it("uses ordinal candidate handles instead of UUIDs in the model prompt", async () => {
    await seedFood(CREAM_CHEESE, "cream cheese", "en", "cream cheese");
    await seedFood(COTTAGE_CHEESE, "cottage cheese", "en", "cottage cheese");
    const provider = new CaptureProvider({
      content: JSON.stringify({
        decisions: [existing(1, 1)],
      }),
      model: "fixture-cheap",
      promptTokens: 10,
      completionTokens: 10,
    });
    const [result] = await matchFoodsBatched(
      [{ key: "line", rawFoodString: "cheese" }],
      {
        tx: db as never,
        recipeLanguage: "en",
        embeddingsEnabled: false,
        provider,
      },
    );

    expect(result?.result.foodId).toBe(CREAM_CHEESE);
    const prompt = provider.calls[0]?.messages.find(
      (message) => message.role === "user",
    );
    expect(prompt?.content).toContain('1. display="cream cheese"');
    expect(prompt?.content).not.toContain(CREAM_CHEESE);
    expect(prompt?.content).not.toContain(COTTAGE_CHEESE);
  });

  it("rejects a hallucinated candidate position while retaining real candidates for review", async () => {
    await seedFood(CREAM_CHEESE, "cream cheese", "en", "cream cheese");
    await seedFood(COTTAGE_CHEESE, "cottage cheese", "en", "cottage cheese");
    const [result] = await matchFoodsBatched(
      [{ key: "line", rawFoodString: "cheese" }],
      {
        tx: db as never,
        recipeLanguage: "en",
        embeddingsEnabled: false,
        provider: new ReplayClient([
          chat(JSON.stringify({ decisions: [existing(1, 99)] })),
        ]),
      },
    );
    expect(result?.result).toEqual({
      foodId: null,
      matchState: "unmatched",
      via: "none",
    });
    expect(result?.candidateFoodIds).toEqual(
      expect.arrayContaining([CREAM_CHEESE, COTTAGE_CHEESE]),
    );
  });

  it("rejects UUID-like canonical keys from new_food responses", async () => {
    await seedFood(CREAM_CHEESE, "cream cheese", "en", "cream cheese");
    await seedFood(COTTAGE_CHEESE, "cottage cheese", "en", "cottage cheese");
    const malformed = JSON.stringify({
      decisions: [
        {
          line: 1,
          decision: {
            decision: "new_food",
            displayName: "papryka wędzona",
            canonicalKey: "84dcf7d0-0b0a-4977-b727-1cbe2db4d74b",
            language: "pl",
          },
        },
      ],
    });
    const [result] = await matchFoodsBatched(
      [{ key: "line", rawFoodString: "cheese" }],
      {
        tx: db as never,
        recipeLanguage: "en",
        embeddingsEnabled: false,
        // callStructured makes one repair attempt; both responses are bad,
        // so the line stays unmatched and no duplicate food is inserted.
        provider: new ReplayClient([chat(malformed), chat(malformed)]),
      },
    );

    expect(result?.result).toEqual({
      foodId: null,
      matchState: "unmatched",
      via: "none",
    });
    const duplicates = await db
      .select({ id: schema.foods.id })
      .from(schema.foods)
      .where(eq(schema.foods.displayName, "papryka wędzona"));
    expect(duplicates).toEqual([]);
  });

  it("persists matched, suggested, and parser-rejected lines then chains", async () => {
    await seedFood(CREAM_CHEESE, "cream cheese", "en", "cream cheese");
    await seedFood(COTTAGE_CHEESE, "cottage cheese", "en", "cottage cheese");
    const { job, recipe } = await fixture(["cheese", "kurkumy", null]);
    const provider = new CaptureProvider({
      content: JSON.stringify({
        decisions: [
          existing(1, 1),
          { line: 2, decision: { decision: "suggest", names: ["turmeric"] } },
        ],
      }),
      model: "fixture-cheap",
      promptTokens: 10,
      completionTokens: 10,
    });

    await matchFoods(job.id, { provider });

    const [matched, suggested, rejected] = await linesOf(recipe.id);
    expect(matched).toMatchObject({
      foodId: CREAM_CHEESE,
      matchState: "matched",
      candidateFoodIds: null,
    });
    expect(suggested).toMatchObject({
      foodId: null,
      matchState: "unmatched",
      candidateFoodNames: ["turmeric"],
    });
    expect(rejected).toMatchObject({
      foodText: null,
      foodId: null,
      candidateFoodIds: null,
      candidateFoodNames: null,
    });
    expect(provider.calls).toHaveLength(1);
    const prompt = provider.calls[0]?.messages.find(
      (message) => message.role === "user",
    );
    expect(prompt?.content).toContain(
      "Recipe context: New York Cheesecake — tags: dessert",
    );
    const [advanced] = await db
      .select()
      .from(schema.importJobs)
      .where(eq(schema.importJobs.id, job.id));
    expect(advanced.step).toBe("suggest_tags");
  });
});
