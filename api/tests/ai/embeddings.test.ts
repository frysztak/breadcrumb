import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

import { PostgreSqlContainer } from "@testcontainers/postgresql";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { EmbedRequest } from "../../src/ai/provider.js";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "../../src/db/schema/index.js";


// breadcrumb-raz.19 acceptance, embeddings side: batching (64/request),
// usage rows per batch, budgets cover embeddings, and null-when-unset is
// covered in gateway.test.ts (this file runs with EMBEDDING_MODEL SET so the
// batch path is exercised).
let container: StartedPostgreSqlContainer;
let db: NodePgDatabase<typeof schema>;
let pool: Pool;

let aiUsage: (typeof import("../../src/db/schema/index.js"))["aiUsage"];
let users: (typeof import("../../src/db/schema/index.js"))["users"];
let embed: (typeof import("../../src/ai/embeddings.js"))["embed"];
let ReplayClient: (typeof import("../helpers/ai-fixtures.js"))["ReplayClient"];
let FailClosedProvider: (typeof import("../helpers/ai-fixtures.js"))["FailClosedProvider"];

function fixture(path: string): unknown[] {
  return JSON.parse(
    readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8"),
  );
}

beforeAll(async () => {
  process.env.MODEL_EXTRACTION = "fixture-extraction";
  process.env.EMBEDDING_MODEL = "fixture-embed";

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

  aiUsage = (await import("../../src/db/schema/index.js")).aiUsage;
  users = (await import("../../src/db/schema/index.js")).users;
  embed = (await import("../../src/ai/embeddings.js")).embed;
  const fixtures = await import("../helpers/ai-fixtures.js");
  ReplayClient = fixtures.ReplayClient;
  FailClosedProvider = fixtures.FailClosedProvider;
}, 180_000);

afterAll(async () => {
  await pool.end();
  await container.stop();
});

async function usageRowsForTask(task: string) {
  return db.select().from(aiUsage).where(eq(aiUsage.task, task));
}

describe("embed", () => {
  it("returns [] for empty input without calling the provider", async () => {
    const out = await embed([], { provider: new FailClosedProvider() });
    expect(out).toEqual([]);
  });

  it("batches at 64 per request, preserving order, and records a usage row per batch", async () => {
    // Wrap the replay to capture the request sizes sent to the provider.
    const seen: number[] = [];
    class CapturingReplay extends ReplayClient {
      override embed(req: EmbedRequest) {
        seen.push(req.inputs.length);
        return super.embed(req);
      }
    }
    const replay = new CapturingReplay(
      fixture("../fixtures/ai/embed-two-batches.json") as never,
    );
    const inputs = Array.from({ length: 66 }, (_, i) => `text ${i}`);
    const out = await embed(inputs, { provider: replay });

    // 66 inputs -> one 64-batch + one 2-batch.
    expect(seen).toEqual([64, 2]);
    // Vectors come back per batch, in order.
    expect(out).toHaveLength(4);
    expect(out![0]).toEqual([0.1, 0.2, 0.3]);
    expect(out![2]).toEqual([0.7, 0.8, 0.9]);

    const rows = await usageRowsForTask("embed");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ model: "fixture-embed", promptTokens: 64 });
    expect(rows[1]).toMatchObject({ model: "fixture-embed", promptTokens: 2 });
  });

  it("enforces the budget before any provider call (embeddings covered too)", async () => {
    // ai_usage.userId is FK-constrained: create a real user to attribute usage.
    const [{ id: userId }] = await db
      .insert(users)
      .values({
        email: `budget-${Date.now()}@example.com`,
        passwordHash: "test",
        displayName: "Budget User",
      })
      .returning({ id: users.id });
    // Seed usage for this user that already exceeds a 1-token budget.
    await db.insert(aiUsage).values({
      userId,
      task: "seed",
      model: "seed",
      promptTokens: 100,
      completionTokens: 0,
    });
    const err = await embed(["x"], {
      budget: { userDailyTokens: 1 },
      userId,
      provider: new FailClosedProvider(),
    }).catch((e: unknown) => e);
    expect(err).toMatchObject({ appCode: "RATE_LIMITED" });
  });
});
