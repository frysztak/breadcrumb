import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { PostgreSqlContainer } from "@testcontainers/postgresql";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { count, desc } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import * as schema from "../../src/db/schema/index.js";

// breadcrumb-raz.19 acceptance, gateway side: structured calls (valid, one
// repair retry, permanent failure), ai_usage recording incl. failures,
// ModelNotConfigured for unconfigured tasks, budget enforcement BEFORE the
// wire, and embed() returning null when no embedding model is configured.
//
// Like the other DB tests, env is set BEFORE dynamically importing modules
// that snapshot config at load (config.ts / db/client.ts). Model env is
// pinned so the file is deterministic regardless of the host shell:
//   MODEL_EXTRACTION / MODEL_CHEAP  set (fixture models)
//   MODEL_VISION                    unset  -> ModelNotConfigured path
//   EMBEDDING_MODEL                 unset  -> embed() returns null
let container: StartedPostgreSqlContainer;
let db: NodePgDatabase<typeof schema>;
let pool: Pool;

// Lazy imports (need DATABASE_URL set first).
let users: (typeof import("../../src/db/schema/index.js"))["users"];
let aiUsage: (typeof import("../../src/db/schema/index.js"))["aiUsage"];
let callStructured: (typeof import("../../src/ai/structured.js"))["callStructured"];
let embed: (typeof import("../../src/ai/embeddings.js"))["embed"];
let transcribeAudio: (typeof import("../../src/ai/transcription.js"))["transcribeAudio"];
let ReplayClient: (typeof import("../helpers/ai-fixtures.js"))["ReplayClient"];
let FailClosedProvider: (typeof import("../helpers/ai-fixtures.js"))["FailClosedProvider"];

const RecipeSchema = z.object({
  title: z.string(),
  servings: z.number().int().positive().nullable(),
  ingredients: z.array(z.string()),
  steps: z.array(z.string()),
});
type Recipe = z.infer<typeof RecipeSchema>;

const VALID_RECIPE: Recipe = {
  title: "Zupa pomidorowa",
  servings: 4,
  ingredients: ["1 kg pomidorów", "2 łyżki oleju"],
  steps: ["Podsmaż cebulę", "Dodaj pomidory i gotuj 20 min"],
};

function fixture(path: string): unknown[] {
  return JSON.parse(
    readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8"),
  );
}

beforeAll(async () => {
  process.env.MODEL_EXTRACTION = "fixture-extraction";
  process.env.MODEL_CHEAP = "fixture-cheap";
  process.env.MODEL_TRANSCRIPTION = "fixture-transcription";
  process.env.TRANSCRIPTION_BASE_URL = "http://transcription.example/v1";
  delete process.env.MODEL_VISION;
  delete process.env.EMBEDDING_MODEL;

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

  const schema = await import("../../src/db/schema/index.js");
  users = schema.users;
  aiUsage = schema.aiUsage;
  callStructured = (await import("../../src/ai/structured.js")).callStructured;
  embed = (await import("../../src/ai/embeddings.js")).embed;
  transcribeAudio = (await import("../../src/ai/transcription.js"))
    .transcribeAudio;
  const fixtures = await import("../helpers/ai-fixtures.js");
  ReplayClient = fixtures.ReplayClient;
  FailClosedProvider = fixtures.FailClosedProvider;
}, 180_000);

afterAll(async () => {
  await pool.end();
  await container.stop();
});

async function createUser(): Promise<string> {
  const [{ id }] = await db
    .insert(users)
    .values({
      email: `u${Date.now()}-${Math.random()}@example.com`,
      passwordHash: "test",
      displayName: "Test User",
    })
    .returning({ id: users.id });
  return id;
}

async function usageCount(): Promise<number> {
  const rows = await db.select({ count: count() }).from(aiUsage);
  return rows[0]?.count ?? 0;
}

async function lastUsageRow() {
  const rows = await db
    .select()
    .from(aiUsage)
    .orderBy(desc(aiUsage.createdAt))
    .limit(1);
  return rows[0];
}

function callOptions(replay: unknown, overrides: Record<string, unknown> = {}) {
  return {
    task: "extraction",
    schema: RecipeSchema,
    system: "system prompt",
    user: "source text",
    provider: replay,
    ...overrides,
  };
}

describe("callStructured", () => {
  it("returns a typed, validated object for a conforming response", async () => {
    const replay = new ReplayClient(
      fixture("../fixtures/ai/structured-valid.json") as never,
    );
    const out = await callStructured(callOptions(replay) as never);
    expect(out).toEqual(VALID_RECIPE);
  });

  it("repairs exactly once when the first response is non-conforming", async () => {
    const replay = new ReplayClient(
      fixture("../fixtures/ai/structured-repair.json") as never,
    );
    const before = await usageCount();
    const out = await callStructured(callOptions(replay) as never);
    expect(out).toEqual(VALID_RECIPE);
    // initial call + one repair retry = 2 usage rows for this call
    expect(await usageCount()).toBe(before + 2);
  });

  it("fails with a readable permanent error after one repair retry", async () => {
    const replay = new ReplayClient(
      fixture("../fixtures/ai/structured-double-fail.json") as never,
    );
    const before = await usageCount();
    const err = await callStructured(callOptions(replay) as never).catch(
      (e: unknown) => e,
    );
    expect(err).toMatchObject({ appCode: "VALIDATION" });
    expect((err as Error).message).toMatch(/one repair retry/);
    expect(await usageCount()).toBe(before + 2);
  });

  it("records ai_usage rows with tokens and provider-reported cost", async () => {
    const replay = new ReplayClient([
      {
        kind: "chat",
        request: {
          model: "gpt-4o-mini",
          messages: [{ role: "system", content: "" }],
        },
        response: {
          content: JSON.stringify(VALID_RECIPE),
          model: "gpt-4o-mini",
          promptTokens: 1000,
          completionTokens: 200,
          costMicros: 270,
        },
      },
    ] as never);
    const userId = await createUser();
    await callStructured(
      callOptions(replay, { task: "cheap", userId }) as never,
    );
    const row = await lastUsageRow();
    expect(row).toMatchObject({
      task: "cheap",
      model: "gpt-4o-mini",
      promptTokens: 1000,
      completionTokens: 200,
      // The fixture reports the provider's exact charge.
      costMicros: 270,
      userId,
    });
  });

  it("leaves cost null when the provider omits it", async () => {
    const replay = new ReplayClient([
      {
        kind: "chat",
        request: {
          model: "gpt-4o-mini",
          messages: [{ role: "system", content: "" }],
        },
        response: {
          content: JSON.stringify(VALID_RECIPE),
          model: "gpt-4o-mini",
          promptTokens: 1000,
          completionTokens: 200,
        },
      },
    ] as never);
    const userId = await createUser();
    await callStructured(
      callOptions(replay, { task: "cheap", userId }) as never,
    );
    expect((await lastUsageRow()).costMicros).toBeNull();
  });

  it("throws ModelNotConfigured for an unconfigured task with a readable message", async () => {
    const err = await callStructured(
      callOptions(new FailClosedProvider(), { task: "vision" }) as never,
    ).catch((e: unknown) => e);
    expect(err).toMatchObject({ appCode: "MODEL_NOT_CONFIGURED" });
    expect((err as Error).message).toMatch(/MODEL_VISION/);
  });
});

describe("transcribeAudio", () => {
  it("returns trimmed text and records token usage", async () => {
    const userId = await createUser();
    const text = await transcribeAudio({
      audio: Buffer.from("fixture audio"),
      userId,
      jobId: "fixture-video-job",
      provider: {
        transcribe: async (request) => {
          expect(request).toMatchObject({
            model: "fixture-transcription",
            filename: "audio.mp3",
            mime: "audio/mpeg",
          });
          return {
            text: "  Add two eggs and whisk.  ",
            model: request.model,
            inputTokens: 12,
            outputTokens: 6,
          };
        },
      },
    });

    expect(text).toBe("Add two eggs and whisk.");
    const row = await lastUsageRow();
    expect(row).toMatchObject({
      userId,
      jobId: "fixture-video-job",
      task: "transcription",
      model: "fixture-transcription",
      promptTokens: 12,
      completionTokens: 6,
      costMicros: null,
    });
  });

  it("records an attempted call when the provider fails", async () => {
    const before = await usageCount();
    await expect(
      transcribeAudio({
        audio: Buffer.from("fixture audio"),
        provider: {
          transcribe: () => Promise.reject(new Error("provider offline")),
        },
      }),
    ).rejects.toThrow("provider offline");
    expect(await usageCount()).toBe(before + 1);
  });
});

describe("budget enforcement (T7.5)", () => {
  it("fails with RATE_LIMITED before any provider call when the per-user budget is exceeded", async () => {
    const userId = await createUser();
    const replay = new ReplayClient(
      fixture("../fixtures/ai/structured-valid.json") as never,
    );
    // First call: 0 used < 10 -> passes, records the fixture's ~150 tokens.
    await callStructured(
      callOptions(replay, { userId, budget: { userDailyTokens: 10 } }) as never,
    );
    const before = await usageCount();
    // Second call: 150 used >= 10 -> RATE_LIMITED, and FailClosedProvider
    // proves no HTTP request was attempted.
    const err = await callStructured(
      callOptions(new FailClosedProvider(), {
        userId,
        budget: { userDailyTokens: 10 },
      }) as never,
    ).catch((e: unknown) => e);
    expect(err).toMatchObject({ appCode: "RATE_LIMITED" });
    // No usage row for the blocked call — it never reached the wire.
    expect(await usageCount()).toBe(before);
  });

  it("treats an instance ceiling of 0 as disabled (config contract)", async () => {
    const replay = new ReplayClient(
      fixture("../fixtures/ai/structured-valid.json") as never,
    );
    const out = await callStructured(
      callOptions(replay, { budget: { instanceCeilingTokens: 0 } }) as never,
    );
    expect(out).toEqual(VALID_RECIPE);
  });

  it("fails with RATE_LIMITED when a positive instance ceiling is exceeded", async () => {
    // Seed a usage row that already exceeds a 1-token ceiling.
    await db.insert(aiUsage).values({
      task: "seed",
      model: "seed",
      promptTokens: 100,
      completionTokens: 0,
    });
    const err = await callStructured(
      callOptions(new FailClosedProvider(), {
        budget: { instanceCeilingTokens: 1 },
      }) as never,
    ).catch((e: unknown) => e);
    expect(err).toMatchObject({ appCode: "RATE_LIMITED" });
  });
});

describe("embed", () => {
  it("returns null (skip, not fail) when EMBEDDING_MODEL is unset", async () => {
    expect(process.env.EMBEDDING_MODEL).toBeUndefined();
    await expect(embed(["anything"])).resolves.toBeNull();
  });
});
