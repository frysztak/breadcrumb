import { createServer, type Server } from "node:http";

import { PostgreSqlContainer } from "@testcontainers/postgresql";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { eq, inArray } from "drizzle-orm";
import { run, type Runner } from "graphile-worker";
import sharp from "sharp";
import { Client, type Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import * as schema from "../../src/db/schema/index.js";

type ClientDb = (typeof import("../../src/db/client.js"))["db"];

let JPEG_1: Buffer;
let JPEG_2: Buffer;

let container: StartedPostgreSqlContainer;
let db: ClientDb;
let pool: Pool;
let runner: Runner;
let listener: Client;
let server: Server;
let baseUrl: string;
let jobs: typeof import("../../src/jobs/index.js");
let userSequence = 0;

interface WireEvent {
  event: {
    type: string;
    jobId?: string;
    status?: string;
    step?: string | null;
  };
}
const events: WireEvent[] = [];

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(
  description: string,
  condition: () => Promise<boolean>,
  timeoutMs = 30_000,
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${description}`);
}

async function enqueueUrl(url: string) {
  userSequence += 1;
  const [user] = await db
    .insert(schema.users)
    .values({
      email: `fetch-${Date.now()}-${userSequence}@example.com`,
      passwordHash: "hash",
      displayName: "Fetch",
    })
    .returning();
  return db.transaction(async (tx) => {
    const [job] = await tx
      .insert(schema.importJobs)
      .values({
        createdByUserId: user.id,
        inputKind: "url",
        inputRef: url,
        step: "fetch",
        // The real translate step (2dn.5) would fire for this Polish page
        // (translate defaults to true, PRIMARY_LANGUAGE defaults to en) and
        // consume a fixture entry this test does not record. Translation
        // has its own acceptance file; fetch exercises the skip path.
        translate: false,
      })
      .returning();
    await jobs.enqueue(
      tx,
      "imports.fetch",
      { importJobId: job.id },
      { jobKey: `import:${job.id}` },
    );
    return job;
  });
}

async function readJob(id: string) {
  const [job] = await db
    .select()
    .from(schema.importJobs)
    .where(eq(schema.importJobs.id, id));
  return job;
}

async function readSource(jobId: string) {
  const [source] = await db
    .select()
    .from(schema.sources)
    .where(eq(schema.sources.importJobId, jobId));
  return source;
}

beforeAll(async () => {
  container = await new PostgreSqlContainer(
    "tensorchord/vchord-postgres:pg18-v1.1.1",
  ).start();
  process.env.DATABASE_URL = container.getConnectionUri();
  process.env.FETCH_ALLOW_PRIVATE_NETWORK = "true";
  process.env.MODEL_EXTRACTION = "fixture-extraction";
  process.env.MODEL_CHEAP = "fixture-cheap";

  ({ db, pool } = await import("../../src/db/client.js"));
  const { runMigrations } = await import("../../src/db/migrate.js");
  await runMigrations();
  const { seedUnits } = await import("../../src/db/seed/units.js");
  await seedUnits(db);
  jobs = await import("../../src/jobs/index.js");
  await import("../../src/jobs/tasks/index.js");
  [JPEG_1, JPEG_2] = await Promise.all([
    sharp({
      create: { width: 400, height: 300, channels: 3, background: "#c84a2d" },
    })
      .jpeg()
      .toBuffer(),
    sharp({
      create: { width: 600, height: 400, channels: 3, background: "#2d6ac8" },
    })
      .jpeg()
      .toBuffer(),
  ]);

  const { _setProviderForTests } = await import("../../src/ai/client.js");
  const { ReplayClient } = await import("../helpers/ai-fixtures.js");
  _setProviderForTests(
    new ReplayClient([
      {
        kind: "chat",
        request: { model: "fixture-extraction", messages: [] },
        response: {
          content: JSON.stringify({
            title: "Bigos staropolski",
            language: "pl",
            servings: "4 servings",
            notes: "Klasyczny polski bigos.",
            ingredients: [
              { rawText: "500 g kapusty kiszonej", section: null },
              { rawText: "300 g kiełbasy", section: null },
              { rawText: "1 cebula", section: null },
            ],
            steps: [
              { text: "Poszatkuj kapustę.", section: "Przygotowanie" },
              {
                text: "Podsmaż kiełbasę i cebulę.",
                section: "Przygotowanie",
              },
              {
                text: "Duś wszystko razem 2 godziny.",
                section: "Duszenie",
              },
            ],
          }),
          model: "fixture-extraction",
          promptTokens: 1,
          completionTokens: 1,
        },
      },
      {
        kind: "chat",
        request: { model: "fixture-extraction", messages: [] },
        response: {
          content: JSON.stringify({
            lines: [
              {
                quantityMin: 500,
                quantityMax: null,
                unitRaw: "g",
                food: "kapusta",
                prepNote: null,
              },
              {
                quantityMin: 300,
                quantityMax: null,
                unitRaw: "g",
                food: "kiełbasa",
                prepNote: null,
              },
              {
                quantityMin: 1,
                quantityMax: null,
                unitRaw: null,
                food: "cebula",
                prepNote: null,
              },
            ],
          }),
          model: "fixture-extraction",
          promptTokens: 1,
          completionTokens: 1,
        },
      },
      {
        kind: "chat",
        request: { model: "fixture-cheap", messages: [] },
        response: {
          content: JSON.stringify({
            decisions: [
              {
                line: 1,
                decision: { decision: "suggest", names: ["kapusta kiszona"] },
              },
              {
                line: 2,
                decision: { decision: "suggest", names: ["kiełbasa"] },
              },
              { line: 3, decision: { decision: "suggest", names: ["cebula"] } },
            ],
          }),
          model: "fixture-cheap",
          promptTokens: 1,
          completionTokens: 1,
        },
      },
      // suggest_tags (breadcrumb-2dn.21) makes one more cheap-model call.
      {
        kind: "chat",
        request: { model: "fixture-cheap", messages: [] },
        response: {
          content: JSON.stringify({ tags: ["obiad", "polskie"] }),
          model: "fixture-cheap",
          promptTokens: 1,
          completionTokens: 1,
        },
      },
    ]),
  );

  server = createServer((request, response) => {
    if (request.url === "/wp") {
      response.writeHead(302, { location: "/wp-final" });
      response.end();
      return;
    }
    if (request.url === "/wp-final") {
      const recipe = {
        "@context": "https://schema.org",
        "@type": "Recipe",
        name: "Bigos staropolski",
        recipeYield: "4 servings",
        // Structured markup is incomplete; the visible page text below has
        // the quantities the structure model must recover.
        recipeIngredient: ["kapusta kiszona", "kiełbasa", "cebula"],
        recipeInstructions: [
          {
            "@type": "HowToSection",
            name: "Przygotowanie",
            itemListElement: [
              { "@type": "HowToStep", text: "Poszatkuj kapustę." },
              {
                "@type": "HowToStep",
                text: "Podsmaż kiełbasę i cebulę.",
              },
            ],
          },
          {
            "@type": "HowToSection",
            name: "Duszenie",
            itemListElement: [
              { "@type": "HowToStep", text: "Duś wszystko razem 2 godziny." },
            ],
          },
        ],
        inLanguage: "pl-PL",
        description: "Klasyczny polski bigos.",
        image: [
          `${baseUrl}/one.jpg`,
          `${baseUrl}/two.jpg`,
          `${baseUrl}/missing.jpg`,
        ],
      };
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(`
        <script type="application/ld+json">${JSON.stringify(recipe)}</script>
        <article>
          <h1>Bigos staropolski</h1>
          <h2>Składniki</h2>
          <ul>
            <li>500 g kapusty kiszonej</li>
            <li>300 g kiełbasy</li>
            <li>1 cebula</li>
          </ul>
          <h2>Przygotowanie</h2>
          <ol>
            <li>Poszatkuj kapustę.</li>
            <li>Podsmaż kiełbasę i cebulę.</li>
            <li>Duś wszystko razem 2 godziny.</li>
          </ol>
        </article>
      `);
      return;
    }
    if (request.url === "/one.jpg" || request.url === "/two.jpg") {
      response.writeHead(200, { "content-type": "image/jpeg" });
      response.end(request.url === "/one.jpg" ? JPEG_1 : JPEG_2);
      return;
    }
    response.writeHead(404, { "content-type": "text/plain" });
    response.end("not found");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string")
    throw new Error("no port");
  baseUrl = `http://127.0.0.1:${address.port}`;

  runner = await run({
    pgPool: pool,
    concurrency: 2,
    pollInterval: 100,
    noHandleSignals: true,
    taskList: jobs.taskList(),
  });
  const { EVENT_CHANNEL } = await import("../../src/notifications/bus.js");
  listener = new Client({ connectionString: process.env.DATABASE_URL });
  await listener.connect();
  await listener.query(`LISTEN ${EVENT_CHANNEL}`);
  listener.on("notification", (message) => {
    if (message.payload === undefined) return;
    try {
      events.push(JSON.parse(message.payload) as WireEvent);
    } catch {
      // Malformed external notifications are irrelevant to this contract.
    }
  });
}, 240_000);

afterAll(async () => {
  await listener.end();
  await runner.stop().catch(() => {});
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  await pool.end();
  await container.stop();
}, 60_000);

describe("imports.fetch worker acceptance", () => {
  it("takes a real page through the complete pipeline with provenance, images, and events", async () => {
    const job = await enqueueUrl(`${baseUrl}/wp`);
    await waitFor(
      "URL import to reach review",
      async () => (await readJob(job.id))?.status === "needs_review",
    );

    expect(await readJob(job.id)).toMatchObject({
      status: "needs_review",
      step: "dedupe",
      attempts: 1,
      extractionPath: "jsonld_clean",
    });
    const source = await readSource(job.id);
    expect(source).toMatchObject({
      kind: "web",
      url: `${baseUrl}/wp-final`,
      readerText: expect.stringContaining("500 g kapusty kiszonej"),
      mappedData: expect.objectContaining({
        title: "Bigos staropolski",
        language: "pl",
        ingredients: [
          { rawText: "kapusta kiszona", section: null },
          { rawText: "kiełbasa", section: null },
          { rawText: "cebula", section: null },
        ],
        steps: [
          { text: "Poszatkuj kapustę.", section: "Przygotowanie" },
          {
            text: "Podsmaż kiełbasę i cebulę.",
            section: "Przygotowanie",
          },
          {
            text: "Duś wszystko razem 2 godziny.",
            section: "Duszenie",
          },
        ],
      }),
    });
    expect(source.contentSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(source.structuredData).toMatchObject({ name: "Bigos staropolski" });

    const [savedIngredients, savedSteps] = await Promise.all([
      db
        .select({ rawText: schema.ingredientLines.rawText })
        .from(schema.ingredientLines)
        .where(eq(schema.ingredientLines.recipeId, source.recipeId!))
        .orderBy(schema.ingredientLines.position),
      db
        .select({ text: schema.steps.text, section: schema.steps.section })
        .from(schema.steps)
        .where(eq(schema.steps.recipeId, source.recipeId!))
        .orderBy(schema.steps.position),
    ]);
    expect(savedIngredients.map((line) => line.rawText)).toEqual([
      "500 g kapusty kiszonej",
      "300 g kiełbasy",
      "1 cebula",
    ]);
    expect(savedSteps).toEqual([
      { text: "Poszatkuj kapustę.", section: "Przygotowanie" },
      {
        text: "Podsmaż kiełbasę i cebulę.",
        section: "Przygotowanie",
      },
      { text: "Duś wszystko razem 2 godziny.", section: "Duszenie" },
    ]);

    await waitFor("downloaded image thumbnails", async () => {
      const thumbnails = await db
        .select({ thumbKey: schema.blobs.thumbKey })
        .from(schema.sourceImages)
        .innerJoin(
          schema.blobs,
          eq(schema.blobs.id, schema.sourceImages.blobId),
        )
        .where(eq(schema.sourceImages.sourceId, source.id));
      return (
        thumbnails.length === 2 &&
        thumbnails.every((image) => image.thumbKey !== null)
      );
    });

    const images = await db
      .select()
      .from(schema.sourceImages)
      .where(eq(schema.sourceImages.sourceId, source.id))
      .orderBy(schema.sourceImages.position);
    expect(images.map((image) => image.position)).toEqual([0, 1]);
    const blobs = await db
      .select()
      .from(schema.blobs)
      .where(
        inArray(
          schema.blobs.id,
          images.map((image) => image.blobId),
        ),
      );
    expect(blobs).toHaveLength(2);
    expect(blobs.every((blob) => blob.mime === "image/jpeg")).toBe(true);

    await waitFor("needs_review event", async () =>
      events.some(
        ({ event }) =>
          event.jobId === job.id &&
          event.status === "needs_review" &&
          event.step === "dedupe",
      ),
    );
  }, 90_000);

  it("fails a permanent fetch once with a stable user message and a wire event", async () => {
    const job = await enqueueUrl(`${baseUrl}/missing`);
    await waitFor(
      "missing page to fail",
      async () => (await readJob(job.id))?.status === "failed",
    );

    const failed = await readJob(job.id);
    expect(failed).toMatchObject({
      status: "failed",
      step: "fetch",
      attempts: 1,
    });
    expect(JSON.parse(failed.lastError!)).toMatchObject({
      key: "inbox:error.pageUnavailable",
      params: { status: 404 },
    });
    expect(await readSource(job.id)).toBeUndefined();
    await waitFor("failed event", async () =>
      events.some(
        ({ event }) =>
          event.jobId === job.id &&
          event.status === "failed" &&
          event.step === "fetch",
      ),
    );
  }, 60_000);
});
