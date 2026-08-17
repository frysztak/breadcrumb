import type {
  AiProvider,
  ChatRequest,
  ChatResponse,
} from "../../src/ai/provider.js";
import * as schema from "../../src/db/schema/index.js";
import { asc, eq, inArray } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { useRollback, useTestDb, type Db } from "../harness/db.js";
import { installGraphileWorkerSchema } from "../harness/queue.js";
import { ReplayClient, type FixtureEntry } from "../helpers/ai-fixtures.js";

useRollback();

let db: Db;
let makeUser: (typeof import("../harness/factories.js"))["makeUser"];
let suggestTags: (typeof import("../../src/jobs/tasks/suggest-tags.js"))["suggestTags"];
let selectExistingTagShortlist: (typeof import("../../src/jobs/tasks/suggest-tags.js"))["selectExistingTagShortlist"];
let buildSuggestTagsPrompt: (typeof import("../../src/jobs/tasks/suggest-tags.js"))["buildSuggestTagsPrompt"];
let suggestedTagsSchema: (typeof import("../../src/jobs/tasks/suggest-tags.js"))["suggestedTagsSchema"];
let MAX_EXISTING_TAG_CONTEXT: (typeof import("../../src/jobs/tasks/suggest-tags.js"))["MAX_EXISTING_TAG_CONTEXT"];
let PermanentError: (typeof import("../../src/jobs/retry.js"))["PermanentError"];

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

async function user() {
  return makeUser(db, { email: `tags-${crypto.randomUUID()}@example.com` });
}

async function recipe(ownerId: string, title = "Bigos") {
  const [row] = await db
    .insert(schema.recipes)
    .values({ title, language: "pl", state: "draft", importedByUserId: ownerId })
    .returning();
  return row!;
}

async function importJob(
  ownerId: string,
  recipeId: string | null,
  overrides: Partial<typeof schema.importJobs.$inferInsert> = {},
) {
  const [row] = await db
    .insert(schema.importJobs)
    .values({
      createdByUserId: ownerId,
      inputKind: "text",
      readerText: "fixture",
      recipeId,
      status: "running",
      step: "suggest_tags",
      attempts: 1,
      ...overrides,
    })
    .returning();
  return row!;
}

async function tag(name: string, normalisedName = name) {
  const [row] = await db
    .insert(schema.tags)
    .values({ name, normalisedName })
    .returning();
  return row!;
}

async function seedUsage(tagId: string, count: number) {
  for (let i = 0; i < count; i++) {
    const [other] = await db
      .insert(schema.recipes)
      .values({ title: `usage-${crypto.randomUUID()}` })
      .returning();
    await db
      .insert(schema.recipeTags)
      .values({ recipeId: other!.id, tagId });
  }
}

const tagsOf = (recipeId: string) =>
  db
    .select({
      tagId: schema.recipeTags.tagId,
      name: schema.tags.name,
      normalisedName: schema.tags.normalisedName,
    })
    .from(schema.recipeTags)
    .innerJoin(schema.tags, eq(schema.recipeTags.tagId, schema.tags.id))
    .where(eq(schema.recipeTags.recipeId, recipeId))
    .orderBy(asc(schema.tags.name));

beforeAll(async () => {
  ({ db } = await useTestDb({ env: { MODEL_CHEAP: "fixture-cheap" } }));
  await installGraphileWorkerSchema();
  ({ makeUser } = await import("../harness/factories.js"));
  // Register every task: suggest_tags chains to imports.embed, and the
  // enqueue inside chain() must find the next task in the registry.
  await import("../../src/jobs/tasks/index.js");
  ({
    suggestTags,
    selectExistingTagShortlist,
    buildSuggestTagsPrompt,
    suggestedTagsSchema,
    MAX_EXISTING_TAG_CONTEXT,
  } = await import("../../src/jobs/tasks/suggest-tags.js"));
  ({ PermanentError } = await import("../../src/jobs/retry.js"));
}, 180_000);

describe("tag suggestion schema and prompt", () => {
  it("enforces the issue caps: max 8 tags, each at most 40 chars", () => {
    expect(
      suggestedTagsSchema.safeParse({ tags: ["obiad", "szybkie"] }).success,
    ).toBe(true);
    expect(
      suggestedTagsSchema.safeParse({
        tags: ["1", "2", "3", "4", "5", "6", "7", "8", "9"],
      }).success,
    ).toBe(false);
    expect(
      suggestedTagsSchema.safeParse({ tags: ["a".repeat(41)] }).success,
    ).toBe(false);
    expect(suggestedTagsSchema.safeParse({ tags: [""] }).success).toBe(false);
  });

  it("shows the recipe language, content and the reuse list", () => {
    const prompt = buildSuggestTagsPrompt({
      title: "Bigos",
      language: "pl",
      ingredients: ["kapusta", "kiełbasa"],
      stepsSummary: "Dusić godzinę.",
      existingTagNames: ["obiad", "mięso"],
    });
    expect(prompt).toContain("Recipe language: pl");
    expect(prompt).toContain("Title: Bigos");
    expect(prompt).toContain("1. kapusta");
    expect(prompt).toContain("Steps summary: Dusić godzinę.");
    expect(prompt).toContain("Existing tags (REUSE verbatim when one fits):");
    expect(prompt).toContain("- obiad");
    expect(prompt).toContain("Suggest up to 8 tags");
  });
});

describe("existing-tag shortlist", () => {
  it("caps at the most-used N and adds title-similar tags beyond the cap", async () => {
    const kept = [];
    for (let i = 0; i < MAX_EXISTING_TAG_CONTEXT; i++) {
      const t = await tag(`t-${String(i).padStart(3, "0")}`);
      await seedUsage(t.id, 1);
      kept.push(t.id);
    }
    const bigos = await tag("bigos"); // usage 0, fits the long title
    const xyzzy = await tag("xyzzy"); // usage 0, unrelated

    // Deliberately long: with word_similarity's arguments inverted the
    // score divides by the title's trigram count and this title scores
    // ~0.13, below the floor — this is the regression guard for the
    // needle-first order.
    const shortlist = await selectExistingTagShortlist(
      "Bigos staropolski z kapustą kiszoną i grzybami",
    );
    const ids = shortlist.map((t) => t.id);

    expect(shortlist).toHaveLength(MAX_EXISTING_TAG_CONTEXT + 1);
    for (const id of kept) expect(ids).toContain(id);
    expect(ids).toContain(bigos.id);
    expect(ids).not.toContain(xyzzy.id);
    // Deterministic order: usage desc; bigos (0) sorts last.
    expect(ids.at(-1)).toBe(bigos.id);
  });

  it("dedupes a tag that is both most-used and title-similar", async () => {
    const soup = await tag("soup");
    await seedUsage(soup.id, 1);
    for (let i = 0; i < MAX_EXISTING_TAG_CONTEXT - 1; i++) {
      const t = await tag(`s-${String(i).padStart(3, "0")}`);
      await seedUsage(t.id, 1);
    }

    const shortlist = await selectExistingTagShortlist("Tomato soup");
    expect(shortlist).toHaveLength(MAX_EXISTING_TAG_CONTEXT);
    expect(shortlist.filter((t) => t.id === soup.id)).toHaveLength(1);
  });
});

describe("imports.suggest_tags", () => {
  it("reuses the existing row verbatim and attaches to the draft, then chains", async () => {
    const owner = await user();
    const draft = await recipe(owner.id, "Zupa pomidorowa");
    const obiad = await tag("obiad");
    await seedUsage(obiad.id, 1);
    const job = await importJob(owner.id, draft.id);
    await db.insert(schema.ingredientLines).values({
      recipeId: draft.id,
      position: 0,
      rawText: "2 kg pomidorów",
      foodText: "pomidory",
    });
    const provider = new CaptureProvider({
      content: JSON.stringify({ tags: ["Obiad ", "szybkie", "obiad"] }),
      model: "fixture-cheap",
      promptTokens: 10,
      completionTokens: 10,
    });

    await suggestTags(job.id, { provider });

    const attached = await tagsOf(draft.id);
    expect(attached.map((t) => t.name)).toEqual(["obiad", "szybkie"]);
    expect(attached[0]?.tagId).toBe(obiad.id); // the EXISTING row, reused
    const obiadRows = await db
      .select()
      .from(schema.tags)
      .where(eq(schema.tags.normalisedName, "obiad"));
    expect(obiadRows).toHaveLength(1); // no "Obiady"/"Obiad" duplicate created
    const [advanced] = await db
      .select()
      .from(schema.importJobs)
      .where(eq(schema.importJobs.id, job.id));
    expect(advanced.step).toBe("embed");
  });

  it("sends the instance's existing tags in the prompt", async () => {
    const owner = await user();
    const draft = await recipe(owner.id, "Bigos z kapustą");
    const obiad = await tag("obiad");
    await seedUsage(obiad.id, 1);
    await tag("xyzzy");
    const job = await importJob(owner.id, draft.id);
    const provider = new CaptureProvider({
      content: JSON.stringify({ tags: ["obiad"] }),
      model: "fixture-cheap",
      promptTokens: 10,
      completionTokens: 10,
    });

    await suggestTags(job.id, { provider });

    const prompt = provider.calls[0]?.messages.find(
      (message) => message.role === "user",
    );
    expect(prompt?.content).toContain("- obiad");
    expect(prompt?.content).not.toContain("xyzzy");
  });

  it("never attaches more than 8 tags", async () => {
    const owner = await user();
    const draft = await recipe(owner.id);
    const job = await importJob(owner.id, draft.id);
    const provider = new CaptureProvider({
      content: JSON.stringify({
        tags: ["1", "2", "3", "4", "5", "6", "7", "8"],
      }),
      model: "fixture-cheap",
      promptTokens: 10,
      completionTokens: 10,
    });

    await suggestTags(job.id, { provider });
    expect(await tagsOf(draft.id)).toHaveLength(8);
  });

  it("does not duplicate a tag already on the draft", async () => {
    const owner = await user();
    const draft = await recipe(owner.id);
    const existing = await tag("obiad");
    await db
      .insert(schema.recipeTags)
      .values({ recipeId: draft.id, tagId: existing.id });
    const job = await importJob(owner.id, draft.id);
    const provider = new CaptureProvider({
      content: JSON.stringify({ tags: ["obiad"] }),
      model: "fixture-cheap",
      promptTokens: 10,
      completionTokens: 10,
    });

    await suggestTags(job.id, { provider });
    const attached = await tagsOf(draft.id);
    expect(attached).toHaveLength(1);
    expect(attached[0]?.tagId).toBe(existing.id);
  });

  it("skips (chains on, untagged) when the model keeps violating the schema", async () => {
    const owner = await user();
    const draft = await recipe(owner.id);
    const job = await importJob(owner.id, draft.id);
    const tooMany = JSON.stringify({
      tags: ["1", "2", "3", "4", "5", "6", "7", "8", "9"],
    });
    const provider = new ReplayClient([chat(tooMany), chat(tooMany)]);

    await suggestTags(job.id, { provider });

    expect(await tagsOf(draft.id)).toHaveLength(0);
    const [advanced] = await db
      .select()
      .from(schema.importJobs)
      .where(eq(schema.importJobs.id, job.id));
    expect(advanced.step).toBe("embed");
  });

  it("never exceeds 8 tags on a draft when the task re-runs", async () => {
    const owner = await user();
    const draft = await recipe(owner.id);
    const job = await importJob(owner.id, draft.id);
    // A re-delivered task's earlier batch is already on the draft: the new
    // reply tops it up to 8, never appends.
    for (let i = 0; i < 6; i++) {
      const oldTag = await tag(`old-${i}`);
      await db
        .insert(schema.recipeTags)
        .values({ recipeId: draft.id, tagId: oldTag.id });
    }
    const provider = new CaptureProvider({
      content: JSON.stringify({
        tags: ["1", "2", "3", "4", "5", "6", "7", "8"],
      }),
      model: "fixture-cheap",
      promptTokens: 10,
      completionTokens: 10,
    });

    await suggestTags(job.id, { provider });

    const attached = await tagsOf(draft.id);
    expect(attached).toHaveLength(8);
    expect(attached.map((t) => t.name)).toEqual(
      expect.arrayContaining(["1", "2"]),
    );
    // The trimmed names never resolve into tags — no orphan rows minted.
    const orphaned = await db
      .select()
      .from(schema.tags)
      .where(
        inArray(schema.tags.name, ["3", "4", "5", "6", "7", "8"]),
      );
    expect(orphaned).toHaveLength(0);
  });

  it("rejects a job with no recipe", async () => {
    const owner = await user();
    const job = await importJob(owner.id, null);
    await expect(suggestTags(job.id)).rejects.toBeInstanceOf(PermanentError);
  });
});
