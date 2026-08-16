import { beforeAll, describe, expect, it } from "vitest";
import { asc, eq } from "drizzle-orm";

import type {
  ChatRequest,
  ChatResponse,
  AiProvider,
} from "../../src/ai/provider.js";
import * as schema from "../../src/db/schema/index.js";
import { useRollback, useTestDb, type Db } from "../harness/db.js";
import { installGraphileWorkerSchema } from "../harness/queue.js";
import { ReplayClient, type FixtureEntry } from "../helpers/ai-fixtures.js";

useRollback();

/**
 * imports.match_foods (breadcrumb-2dn.20) acceptance, task + seam side.
 * Same container pattern as parse-ingredients.test.ts: seeded foods make
 * deterministic layers resolve without any model; ReplayClient entries (or
 * a CaptureProvider) cover the LLM disambiguation branches. EMBEDDING_MODEL
 * is not set in this worker's config, so the vector step degrades and the
 * cascade runs 1->2->3->5 (the Foundation suite owns the vector step).
 *
 * Fixed UUIDs let fixtures reference candidate foods by id.
 */

const ID = (n: number) => `aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa${n}`;
const FLOUR = ID(1);
const SALT = ID(2);
const CREAM_CHEESE = ID(3);
const COTTAGE_CHEESE = ID(4);
const TOMATO = ID(5);
const PUMPKIN_SEEDS = ID(6);
const TWAROG = ID(7);

let db: Db;
let makeUser: (typeof import("../harness/factories.js"))["makeUser"];
let matchFoods: (typeof import("../../src/jobs/tasks/match-foods.js"))["matchFoods"];
let matchFoodsBatched: (typeof import("../../src/domain/foods/match.js"))["matchFoodsBatched"];
let countMatchVias: (typeof import("../../src/jobs/tasks/match-foods.js"))["countMatchVias"];
let buildRecipeContext: (typeof import("../../src/jobs/tasks/match-foods.js"))["buildRecipeContext"];

/** A chat fixture whose content is raw JSON (the provider's reply text). */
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

/** One batched decision as the model returns it. */
function existing(line: number, foodId: string) {
  return { line, decision: { decision: "existing", foodId } };
}
function newFood(line: number, displayName: string, canonicalKey: string) {
  return { line, decision: { decision: "new_food", displayName, canonicalKey } };
}

/** Captures every chat request, then answers with a canned response — used
 * to assert what the disambiguation prompt actually contained. */
class CaptureProvider implements AiProvider {
  readonly calls: ChatRequest[] = [];
  constructor(private readonly response: ChatResponse) {}
  chat(req: ChatRequest): Promise<ChatResponse> {
    this.calls.push(req);
    return Promise.resolve(this.response);
  }
  embed(): Promise<never> {
    throw new Error("embed must not be called in match_foods");
  }
}

async function seedFood(
  id: string,
  canonicalKey: string,
  language: string,
  displayName: string,
) {
  await db
    .insert(schema.foods)
    .values({ id, canonicalKey, language, displayName });
}

async function seedAlias(foodId: string, name: string) {
  await db.insert(schema.foodAliases).values({ foodId, name, source: "user" });
}

/** Insert a user + recipe + import job + ingredient lines, one transaction. */
async function fixture(opts: {
  language: string | null;
  title?: string;
  /** foodText per line, in order; null = a line the parser rejected. */
  foods: Array<string | null>;
  tagNames?: string[];
}) {
  const user = await makeUser(db, {
    email: `match-${crypto.randomUUID()}@example.com`,
  });
  const [recipe] = await db
    .insert(schema.recipes)
    .values({
      title: opts.title ?? "Match fixture",
      language: opts.language,
      importedByUserId: user.id,
    })
    .returning({ id: schema.recipes.id });
  const [job] = await db
    .insert(schema.importJobs)
    .values({
      createdByUserId: user.id,
      inputKind: "text",
      readerText: "fixture",
      recipeId: recipe!.id,
      status: "running",
      step: "match_foods",
      attempts: 1,
    })
    .returning();
  await db.insert(schema.ingredientLines).values(
    opts.foods.map((foodText, position) => ({
      recipeId: recipe!.id,
      position,
      rawText: foodText ?? "(unparsed line)",
      foodText,
      quantityMin: null,
      quantityMax: null,
      quantityRaw: null,
      unit: null,
      foodId: null,
      prepNote: null,
      matchState: "unmatched" as const,
    })),
  );
  for (const name of opts.tagNames ?? []) {
    const [tag] = await db
      .insert(schema.tags)
      .values({ name, normalisedName: name })
      .returning({ id: schema.tags.id });
    await db
      .insert(schema.recipeTags)
      .values({ recipeId: recipe!.id, tagId: tag!.id });
  }
  return { user, recipe: recipe!, job: job! };
}

async function linesOf(recipeId: string) {
  return db
    .select()
    .from(schema.ingredientLines)
    .where(eq(schema.ingredientLines.recipeId, recipeId))
    .orderBy(asc(schema.ingredientLines.position));
}

async function jobOf(jobId: string) {
  const [job] = await db
    .select()
    .from(schema.importJobs)
    .where(eq(schema.importJobs.id, jobId));
  return job!;
}

beforeAll(async () => {
  ({ db } = await useTestDb({ env: { MODEL_CHEAP: "fixture-cheap" } }));
  // chain() enqueues imports.suggest_tags via graphile_worker.add_job inside
  // the step's transaction — the shared harness container needs the queue
  // schema installed (same as parse-ingredients.test.ts).
  await installGraphileWorkerSchema();
  ({ makeUser } = await import("../harness/factories.js"));
  ({ matchFoods, countMatchVias, buildRecipeContext } = await import(
    "../../src/jobs/tasks/match-foods.js"
  ));
  ({ matchFoodsBatched } = await import("../../src/domain/foods/match.js"));
}, 180_000);

describe("buildRecipeContext", () => {
  it("is title alone when there are no tags", () => {
    expect(buildRecipeContext("Bigos", [])).toBe("Bigos");
  });
  it("appends tags so far", () => {
    expect(buildRecipeContext("Cheesecake", ["dessert", "bake"])).toBe(
      "Cheesecake — tags: dessert, bake",
    );
  });
  it("is undefined when the recipe has neither", () => {
    expect(buildRecipeContext("", [])).toBeUndefined();
  });
});

describe("matchFoodsBatched seam (2dn.20) — per-line via counters", () => {
  it("resolves exact/alias/trigram lines with ZERO LLM calls and counts the vias", async () => {
    await seedFood(FLOUR, "flour", "en", "flour");
    await seedFood(TOMATO, "tomato", "en", "Tomato");
    await seedAlias(TOMATO, "pomodoro");
    await seedFood(PUMPKIN_SEEDS, "pumpkin seeds", "en", "pumpkin seeds");

    const results = await matchFoodsBatched(
      [
        { key: "l1", rawFoodString: "flour" },
        { key: "l2", rawFoodString: "Pomodoro" },
        { key: "l3", rawFoodString: "pumpkin seed" },
      ],
      {
        tx: db as never,
        recipeLanguage: "en",
        embeddingsEnabled: false,
        // No chat entries: any LLM call throws "fixture exhausted".
        provider: new ReplayClient([]),
      },
    );

    expect(results).toEqual([
      {
        key: "l1",
        result: { foodId: FLOUR, matchState: "matched", via: "exact" },
        candidateFoodIds: null,
        candidateFoodNames: null,
      },
      {
        key: "l2",
        result: { foodId: TOMATO, matchState: "matched", via: "alias" },
        candidateFoodIds: null,
        candidateFoodNames: null,
      },
      {
        key: "l3",
        result: { foodId: PUMPKIN_SEEDS, matchState: "matched", via: "trigram" },
        candidateFoodIds: null,
        candidateFoodNames: null,
      },
    ]);
    expect(countMatchVias(results)).toEqual({
      exact: 1,
      alias: 1,
      trigram: 1,
      vector: 0,
      llm: 0,
      created: 0,
      none: 0,
    });
  });

  it("batches several ambiguous lines into ONE LLM call (2dn.20)", async () => {
    await seedFood(CREAM_CHEESE, "cream cheese", "en", "cream cheese");
    await seedFood(COTTAGE_CHEESE, "cottage cheese", "en", "cottage cheese");

    const results = await matchFoodsBatched(
      [
        { key: "l1", rawFoodString: "cheese" },
        { key: "l2", rawFoodString: "cheese" },
      ],
      {
        tx: db as never,
        recipeLanguage: "en",
        embeddingsEnabled: false,
        // ONE fixture for TWO ambiguous lines — a second call would throw.
        provider: new ReplayClient([
          chat(
            JSON.stringify({
              decisions: [existing(1, CREAM_CHEESE), existing(2, COTTAGE_CHEESE)],
            }),
          ),
        ]),
      },
    );

    expect(results).toEqual([
      {
        key: "l1",
        result: { foodId: CREAM_CHEESE, matchState: "matched", via: "llm" },
        candidateFoodIds: null,
        candidateFoodNames: null,
      },
      {
        key: "l2",
        result: { foodId: COTTAGE_CHEESE, matchState: "matched", via: "llm" },
        candidateFoodIds: null,
        candidateFoodNames: null,
      },
    ]);
    expect(countMatchVias(results)).toMatchObject({ llm: 2, none: 0 });
  });

  it("lazy-creates a food the LLM calls new, in the recipe's language", async () => {
    // pl scope: twaróg is a near (LLM-band) candidate for twarożek but not
    // an accept; the fixture answers new_food instead of picking it.
    await seedFood(TWAROG, "twarog", "pl", "Twaróg");

    const results = await matchFoodsBatched(
      [{ key: "l1", rawFoodString: "twarożek" }],
      {
        tx: db as never,
        recipeLanguage: "pl",
        embeddingsEnabled: false,
        provider: new ReplayClient([
          chat(
            JSON.stringify({
              decisions: [newFood(1, "Twarożek", "twarozek")],
            }),
          ),
        ]),
      },
    );

    const [result] = results;
    expect(result!.result).toMatchObject({ matchState: "matched", via: "created" });
    const [created] = await db
      .select()
      .from(schema.foods)
      .where(eq(schema.foods.id, result!.result.foodId!));
    expect(created).toMatchObject({
      displayName: "Twarożek",
      canonicalKey: "twarozek",
      language: "pl",
    });
    expect(countMatchVias(results)).toMatchObject({ created: 1 });
  });

  it("rejects a hallucinated foodId — never a silent wrong match", async () => {
    await seedFood(CREAM_CHEESE, "cream cheese", "en", "cream cheese");
    await seedFood(COTTAGE_CHEESE, "cottage cheese", "en", "cottage cheese");

    const results = await matchFoodsBatched(
      [{ key: "l1", rawFoodString: "cheese" }],
      {
        tx: db as never,
        recipeLanguage: "en",
        embeddingsEnabled: false,
        // foodId is not among the line's candidates.
        provider: new ReplayClient([
          chat(JSON.stringify({ decisions: [existing(1, FLOUR)] })),
        ]),
      },
    );

    expect(results).toEqual([
      {
        key: "l1",
        result: { foodId: null, matchState: "unmatched", via: "none" },
        // The near candidates the LLM rejected stay available as review
        // screen suggestions (2dn.22) — a human may still pick them.
        candidateFoodIds: expect.arrayContaining([
          CREAM_CHEESE,
          COTTAGE_CHEESE,
        ]),
        candidateFoodNames: null,
      },
    ]);
    expect(results[0]!.candidateFoodIds).toHaveLength(2);
  });

  it("generates canonical name suggestions for zero-candidate lines in ONE call (81n)", async () => {
    const results = await matchFoodsBatched(
      [
        { key: "l1", rawFoodString: "xyzzy nonexistent" },
        { key: "l2", rawFoodString: "kurkumy" },
      ],
      {
        tx: db as never,
        recipeLanguage: "pl",
        embeddingsEnabled: false,
        // ONE fixture for TWO zero-candidate lines — a second call throws.
        provider: new ReplayClient([
          chat(
            JSON.stringify({
              decisions: [
                {
                  line: 1,
                  decision: { decision: "suggest", names: ["xyzzy"] },
                },
                {
                  line: 2,
                  decision: { decision: "suggest", names: ["kurkuma"] },
                },
              ],
            }),
          ),
        ]),
      },
    );

    expect(results).toEqual([
      {
        key: "l1",
        result: { foodId: null, matchState: "unmatched", via: "none" },
        candidateFoodIds: [],
        candidateFoodNames: ["xyzzy"],
      },
      {
        key: "l2",
        result: { foodId: null, matchState: "unmatched", via: "none" },
        candidateFoodIds: [],
        candidateFoodNames: ["kurkuma"],
      },
    ]);
    expect(countMatchVias(results)).toMatchObject({ none: 2, llm: 0 });
  });

  it("mixes disambiguation and name suggestions in the SAME call (81n)", async () => {
    await seedFood(CREAM_CHEESE, "cream cheese", "en", "cream cheese");
    await seedFood(COTTAGE_CHEESE, "cottage cheese", "en", "cottage cheese");

    const results = await matchFoodsBatched(
      [
        { key: "ambiguous", rawFoodString: "cheese" },
        { key: "blank", rawFoodString: "kurkumy" },
      ],
      {
        tx: db as never,
        recipeLanguage: "en",
        embeddingsEnabled: false,
        provider: new ReplayClient([
          chat(
            JSON.stringify({
              decisions: [
                existing(1, CREAM_CHEESE),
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

    expect(results).toEqual([
      {
        key: "ambiguous",
        result: { foodId: CREAM_CHEESE, matchState: "matched", via: "llm" },
        candidateFoodIds: null,
        candidateFoodNames: null,
      },
      {
        key: "blank",
        result: { foodId: null, matchState: "unmatched", via: "none" },
        candidateFoodIds: [],
        candidateFoodNames: ["turmeric"],
      },
    ]);
    expect(countMatchVias(results)).toMatchObject({ llm: 1, none: 1 });
  });
});

describe("imports.match_foods task (acceptance)", () => {
  it(
    "a recipe whose ingredients all exist matches with ZERO LLM disambiguation calls",
    async () => {
      await seedFood(FLOUR, "flour", "en", "flour");
      await seedFood(SALT, "salt", "en", "salt");
      const { job, recipe } = await fixture({
        language: "en",
        foods: ["flour", "salt"],
      });

      await matchFoods(job.id, { provider: new ReplayClient([]) });

      const [flourLine, saltLine] = await linesOf(recipe.id);
      expect(flourLine).toMatchObject({
        foodText: "flour",
        foodId: FLOUR,
        matchState: "matched",
        candidateFoodIds: null,
      });
      expect(saltLine).toMatchObject({
        foodText: "salt",
        foodId: SALT,
        matchState: "matched",
        candidateFoodIds: null,
      });
      // The step chained on to suggest_tags, in the same transaction.
      expect(await jobOf(job.id)).toMatchObject({
        status: "running",
        step: "suggest_tags",
      });
    },
    30_000,
  );

  it("resolves an ambiguous ingredient via the LLM with the recipe context (title + tags so far)", async () => {
    await seedFood(CREAM_CHEESE, "cream cheese", "en", "cream cheese");
    await seedFood(COTTAGE_CHEESE, "cottage cheese", "en", "cottage cheese");
    const { job, recipe } = await fixture({
      language: "en",
      title: "New York Cheesecake",
      foods: ["cheese"],
      tagNames: ["dessert"],
    });
    const capture = new CaptureProvider({
      content: JSON.stringify({
        decisions: [existing(1, CREAM_CHEESE)],
      }),
      model: "fixture-cheap",
      promptTokens: 10,
      completionTokens: 10,
    });

    await matchFoods(job.id, { provider: capture });

    const [saved] = await linesOf(recipe.id);
    expect(saved).toMatchObject({
      foodId: CREAM_CHEESE,
      matchState: "matched",
      rawText: "cheese",
    });
    // The disambiguation prompt carried the recipe context and the line's
    // candidates — the "cheese in a cheesecake" signal.
    expect(capture.calls).toHaveLength(1);
    const userMessage = capture.calls[0]!.messages.find(
      (m) => m.role === "user",
    );
    expect(userMessage).toBeDefined();
    expect(userMessage!.content).toContain(
      "Recipe context: New York Cheesecake — tags: dessert",
    );
    expect(userMessage!.content).toContain('Ingredient 1: "cheese"');
    expect(userMessage!.content).toContain(`id=${CREAM_CHEESE}`);
    expect(userMessage!.content).toContain(`id=${COTTAGE_CHEESE}`);
  }, 30_000);

  it("persists below-threshold lines unmatched with name suggestions from the LLM batch (81n)", async () => {
    const { job, recipe } = await fixture({
      language: "en",
      foods: ["a food that exists nowhere"],
    });

    await matchFoods(job.id, {
      provider: new ReplayClient([
        chat(
          JSON.stringify({
            decisions: [
              {
                line: 1,
                decision: {
                  decision: "suggest",
                  names: ["some food"],
                },
              },
            ],
          }),
        ),
      ]),
    });

    const [saved] = await linesOf(recipe.id);
    expect(saved).toMatchObject({
      foodId: null,
      matchState: "unmatched",
      foodText: "a food that exists nowhere",
      candidateFoodIds: [],
      candidateFoodNames: ["some food"],
    });
    // The import still chains on — an unmatched line is not a failure.
    expect(await jobOf(job.id)).toMatchObject({ step: "suggest_tags" });
  }, 30_000);

  it("persists near-candidate suggestions for the review screen when the LLM rejects them (2dn.22)", async () => {
    await seedFood(CREAM_CHEESE, "cream cheese", "en", "cream cheese");
    await seedFood(COTTAGE_CHEESE, "cottage cheese", "en", "cottage cheese");
    const { job, recipe } = await fixture({
      language: "en",
      foods: ["cheese"],
    });

    // The model hallucinates an id outside the candidate list -> rejected,
    // the line stays unmatched, and its near candidates persist for review.
    await matchFoods(job.id, {
      provider: new ReplayClient([
        chat(JSON.stringify({ decisions: [existing(1, FLOUR)] })),
      ]),
    });

    const [saved] = await linesOf(recipe.id);
    expect(saved).toMatchObject({
      foodId: null,
      matchState: "unmatched",
      foodText: "cheese",
      candidateFoodIds: expect.arrayContaining([
        CREAM_CHEESE,
        COTTAGE_CHEESE,
      ]),
    });
    expect(saved!.candidateFoodIds).toHaveLength(2);
    expect(await jobOf(job.id)).toMatchObject({ step: "suggest_tags" });
  }, 30_000);

  it("skips lines the parser rejected (food_text NULL) — they stay untouched", async () => {
    await seedFood(FLOUR, "flour", "en", "flour");
    const { job, recipe } = await fixture({
      language: "en",
      foods: ["flour", null],
    });

    await matchFoods(job.id, { provider: new ReplayClient([]) });

    const [flourLine, rejected] = await linesOf(recipe.id);
    expect(flourLine!.matchState).toBe("matched");
    expect(rejected).toMatchObject({
      foodText: null,
      foodId: null,
      matchState: "unmatched",
      candidateFoodIds: null, // never entered the cascade — nothing persisted
      candidateFoodNames: null,
    });
    // Not part of the cascade: never counted, never an LLM candidate.
    expect(await jobOf(job.id)).toMatchObject({ step: "suggest_tags" });
  }, 30_000);

  it("chains on when every line was rejected by the parser — no cascade, no LLM", async () => {
    const { job } = await fixture({
      language: "en",
      foods: [null, null],
    });

    await matchFoods(job.id, { provider: new ReplayClient([]) });

    expect(await jobOf(job.id)).toMatchObject({ step: "suggest_tags" });
  }, 30_000);

  it("creates a new food through the task and points the line at it", async () => {
    await seedFood(TWAROG, "twarog", "pl", "Twaróg");
    const { job, recipe } = await fixture({
      language: "pl",
      foods: ["twarożek"],
    });

    await matchFoods(job.id, {
      provider: new ReplayClient([
        chat(
          JSON.stringify({
            decisions: [newFood(1, "Twarożek", "twarozek")],
          }),
        ),
      ]),
    });

    const [saved] = await linesOf(recipe.id);
    expect(saved).toMatchObject({ matchState: "matched" });
    const [created] = await db
      .select()
      .from(schema.foods)
      .where(eq(schema.foods.id, saved!.foodId!));
    expect(created).toMatchObject({
      displayName: "Twarożek",
      canonicalKey: "twarozek",
      language: "pl",
    });
  }, 30_000);
});
