import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { PostgreSqlContainer } from "@testcontainers/postgresql";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { eq } from "drizzle-orm";
import { run, type Runner } from "graphile-worker";
import type { Pool } from "pg";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import * as schema from "../../src/db/schema/index.js";

type ClientDb = (typeof import("../../src/db/client.js"))["db"];
type ChatRequest = import("../../src/ai/provider.js").ChatRequest;
type ChatResponse = import("../../src/ai/provider.js").ChatResponse;

class CapturingProvider {
  readonly requests: ChatRequest[] = [];
  private index = 0;
  constructor(private readonly responses: ChatResponse[]) {}
  chat(request: ChatRequest): Promise<ChatResponse> {
    this.requests.push(request);
    const response = this.responses[this.index++];
    if (response === undefined) throw new Error("vision fixture exhausted");
    return Promise.resolve(response);
  }
  embed(): Promise<never> {
    throw new Error("embedding is not expected");
  }
}

let container: StartedPostgreSqlContainer;
let db: ClientDb;
let pool: Pool;
let runner: Runner;
let jobs: typeof import("../../src/jobs/index.js");
let vision: typeof import("../../src/jobs/tasks/vision-extract.js");
let store: import("../../src/storage/blob-store.js").BlobStore;
let provider: CapturingProvider;
let blobRoot: string;
let userSequence = 0;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(description: string, condition: () => Promise<boolean>) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${description}`);
}

async function solidJpeg(width: number, height: number, color: string) {
  return sharp({ create: { width, height, channels: 3, background: color } })
    .jpeg()
    .toBuffer();
}

async function texturedScanJpeg() {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="4000" height="3000">
    <rect width="4000" height="3000" fill="#fff"/>
    <rect x="800" y="600" width="2000" height="1500" fill="#c33b2e"/>
    <circle cx="1400" cy="1100" r="350" fill="#f3c52e"/>
    <circle cx="2200" cy="1600" r="400" fill="#3b78d1"/>
    <rect x="1050" y="1850" width="1400" height="100" fill="#6e1f26"/>
    <rect x="180" y="180" width="1000" height="24" fill="#202020"/>
    <rect x="180" y="260" width="850" height="24" fill="#202020"/>
  </svg>`;
  return sharp(Buffer.from(svg)).jpeg().toBuffer();
}

async function putImage(bytes: Buffer) {
  const { id } = await store.put(bytes, "image/jpeg");
  const [blob] = await db
    .select()
    .from(schema.blobs)
    .where(eq(schema.blobs.id, id));
  return blob;
}

async function enqueueVisionJob(blobIds: string[], enqueue = true) {
  userSequence += 1;
  const [user] = await db
    .insert(schema.users)
    .values({
      email: `vision-${Date.now()}-${userSequence}@example.com`,
      passwordHash: "hash",
      displayName: "Vision",
    })
    .returning();
  return db.transaction(async (tx) => {
    const [job] = await tx
      .insert(schema.importJobs)
      .values({
        createdByUserId: user.id,
        inputKind: "image",
        inputRef: "card.jpg",
        blobId: blobIds[0],
        step: "vision_extract",
        translate: false,
      })
      .returning();
    if (enqueue) {
      await jobs.enqueue(tx, "imports.vision_extract", { importJobId: job.id });
    }
    if (blobIds.length > 0) {
      await tx.insert(schema.importJobBlobs).values(
        blobIds.map((blobId, position) => ({
          importJobId: job.id,
          blobId,
          position,
        })),
      );
    }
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

async function readStoreBytes(blob: typeof schema.blobs.$inferSelect) {
  const stream = await store.get(blob.backendKey);
  const chunks: Buffer[] = [];
  for await (const chunk of stream!) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

beforeAll(async () => {
  container = await new PostgreSqlContainer(
    "tensorchord/vchord-postgres:pg18-v1.1.1",
  ).start();
  process.env.DATABASE_URL = container.getConnectionUri();
  blobRoot = mkdtempSync(path.join(tmpdir(), "breadcrumb-vision-"));
  process.env.BLOB_BACKEND = "fs";
  process.env.BLOB_FS_ROOT = blobRoot;
  process.env.MODEL_VISION = "fixture-vision";
  process.env.MODEL_EXTRACTION = "fixture-extraction";
  process.env.MODEL_CHEAP = "fixture-cheap";

  ({ db, pool } = await import("../../src/db/client.js"));
  const { runMigrations } = await import("../../src/db/migrate.js");
  await runMigrations();
  const { seedUnits } = await import("../../src/db/seed/units.js");
  await seedUnits(db);
  jobs = await import("../../src/jobs/index.js");
  await import("../../src/jobs/tasks/index.js");
  vision = await import("../../src/jobs/tasks/vision-extract.js");
  const { createBlobStore } = await import("../../src/storage/index.js");
  store = await createBlobStore(db, { backend: "fs", fsRoot: blobRoot });

  provider = new CapturingProvider([
    {
      content: JSON.stringify({
        title: "Pierogi babci",
        language: "pl",
        servings: null,
        notes: null,
        ingredients: [
          { rawText: "500 g mąki", section: "Ciasto" },
          { rawText: "2 jajka", section: "Ciasto" },
        ],
        steps: [
          { text: "Zagnieć ciasto.", section: "Ciasto" },
          { text: "Ugotuj pierogi.", section: "Gotowanie" },
        ],
      }),
      model: "fixture-vision",
      promptTokens: 1500,
      completionTokens: 200,
    },
    {
      content: JSON.stringify({
        lines: [
          {
            quantityMin: 500,
            quantityMax: null,
            unitRaw: "g",
            food: "mąka",
            prepNote: null,
          },
          {
            quantityMin: 2,
            quantityMax: null,
            unitRaw: null,
            food: "jajka",
            prepNote: null,
          },
        ],
      }),
      model: "fixture-extraction",
      promptTokens: 100,
      completionTokens: 100,
    },
    {
      content: JSON.stringify({
        decisions: [
          {
            line: 1,
            decision: { decision: "suggest", names: ["mąka pszenna"] },
          },
          { line: 2, decision: { decision: "suggest", names: ["jajko"] } },
        ],
      }),
      model: "fixture-cheap",
      promptTokens: 50,
      completionTokens: 50,
    },
    // suggest_tags (breadcrumb-2dn.21) makes one more cheap-model call.
    {
      content: JSON.stringify({ tags: ["obiad", "polskie"] }),
      model: "fixture-cheap",
      promptTokens: 20,
      completionTokens: 20,
    },
    // A textured scan fixture for the page-crop path.
    {
      content: JSON.stringify({
        title: "Zupa ze zdjęciem",
        language: "pl",
        servings: null,
        notes: null,
        ingredients: [{ rawText: "500 g warzyw", section: null }],
        steps: [{ text: "Ugotuj.", section: null }],
        photoRegions: [{ page: 1, x: 0.2, y: 0.2, w: 0.5, h: 0.5 }],
      }),
      model: "fixture-vision",
      promptTokens: 1500,
      completionTokens: 200,
    },
    {
      content: JSON.stringify({
        lines: [
          {
            quantityMin: 500,
            quantityMax: null,
            unitRaw: "g",
            food: "warzywa",
            prepNote: null,
          },
        ],
      }),
      model: "fixture-extraction",
      promptTokens: 100,
      completionTokens: 100,
    },
    {
      content: JSON.stringify({
        decisions: [
          { line: 1, decision: { decision: "suggest", names: ["warzywo"] } },
        ],
      }),
      model: "fixture-cheap",
      promptTokens: 50,
      completionTokens: 50,
    },
    {
      content: JSON.stringify({ tags: ["zupa"] }),
      model: "fixture-cheap",
      promptTokens: 20,
      completionTokens: 20,
    },
  ]);
  const { _setProviderForTests } = await import("../../src/ai/client.js");
  _setProviderForTests(provider);

  runner = await run({
    pgPool: pool,
    concurrency: 2,
    pollInterval: 100,
    noHandleSignals: true,
    taskList: jobs.taskList(),
  });
}, 240_000);

afterAll(async () => {
  await runner.stop().catch(() => {});
  await pool.end();
  await container.stop();
  rmSync(blobRoot, { recursive: true, force: true });
}, 60_000);

describe("vision import contracts", () => {
  it("turns ordered pages into one reviewed draft, gallery, provenance, and usage record", async () => {
    const first = await putImage(await solidJpeg(2400, 1200, "#c83c28"));
    const second = await putImage(await solidJpeg(900, 2000, "#2878c8"));
    const job = await enqueueVisionJob([first.id, second.id]);
    await waitFor(
      "vision pipeline to reach review",
      async () => (await readJob(job.id)).status === "needs_review",
    );

    const completed = await readJob(job.id);
    expect(completed).toMatchObject({
      status: "needs_review",
      step: "dedupe",
      attempts: 1,
    });
    const [recipe] = await db
      .select()
      .from(schema.recipes)
      .where(eq(schema.recipes.id, completed.recipeId!));
    expect(recipe).toMatchObject({
      title: "Pierogi babci",
      language: "pl",
      state: "draft",
    });
    const [savedIngredients, savedSteps] = await Promise.all([
      db
        .select({
          rawText: schema.ingredientLines.rawText,
          section: schema.ingredientLines.section,
        })
        .from(schema.ingredientLines)
        .where(eq(schema.ingredientLines.recipeId, recipe.id))
        .orderBy(schema.ingredientLines.position),
      db
        .select({ text: schema.steps.text, section: schema.steps.section })
        .from(schema.steps)
        .where(eq(schema.steps.recipeId, recipe.id))
        .orderBy(schema.steps.position),
    ]);
    expect(savedIngredients).toEqual([
      { rawText: "500 g mąki", section: "Ciasto" },
      { rawText: "2 jajka", section: "Ciasto" },
    ]);
    expect(savedSteps).toEqual([
      { text: "Zagnieć ciasto.", section: "Ciasto" },
      { text: "Ugotuj pierogi.", section: "Gotowanie" },
    ]);
    const images = await db
      .select()
      .from(schema.recipeImages)
      .where(eq(schema.recipeImages.recipeId, recipe.id))
      .orderBy(schema.recipeImages.position);
    expect(images.map((image) => image.blobId)).toEqual([first.id, second.id]);
    expect(recipe.mainImageId).toBe(images[0]?.id);
    expect(
      await db
        .select()
        .from(schema.sources)
        .where(eq(schema.sources.importJobId, job.id)),
    ).toEqual([
      expect.objectContaining({
        kind: "image",
        blobId: first.id,
        recipeId: recipe.id,
      }),
    ]);
    expect(
      (
        await db
          .select()
          .from(schema.aiUsage)
          .where(eq(schema.aiUsage.jobId, job.id))
      ).some(
        (usage) => usage.task === "vision" && usage.model === "fixture-vision",
      ),
    ).toBe(true);

    const visionCall = provider.requests.find(
      (request) => request.model === "fixture-vision",
    );
    const parts = visionCall?.messages[1]?.content as Array<{
      type: string;
      text?: string;
    }>;
    expect(parts.filter((part) => part.type === "image_url")).toHaveLength(2);
    expect(parts.find((part) => part.type === "text")?.text).toContain(
      "pages of ONE recipe",
    );
  }, 90_000);

  it("crops dish regions from the full-resolution source and caches thumbnails", async () => {
    const source = await putImage(await texturedScanJpeg());
    const job = await enqueueVisionJob([source.id]);
    await waitFor(
      "cropped vision pipeline to reach review",
      async () => (await readJob(job.id)).status === "needs_review",
    );

    const completed = await readJob(job.id);
    const [recipe] = await db
      .select()
      .from(schema.recipes)
      .where(eq(schema.recipes.id, completed.recipeId!));
    const [image] = await db
      .select()
      .from(schema.recipeImages)
      .where(eq(schema.recipeImages.recipeId, recipe.id));
    expect(image?.blobId).toBeDefined();
    expect(image?.blobId).not.toBe(source.id);

    const cropDerivatives = await db
      .select()
      .from(schema.blobDerivatives)
      .where(eq(schema.blobDerivatives.sourceBlobId, source.id));
    const cropDerivative = cropDerivatives.find(
      (derivative) => derivative.purpose === "page-crop",
    );
    expect(cropDerivative).toMatchObject({
      purpose: "page-crop",
      variant: "page-1-region-0",
      blobId: image!.blobId,
    });
    const [cropBlob] = await db
      .select()
      .from(schema.blobs)
      .where(eq(schema.blobs.id, image!.blobId));
    expect(
      (await sharp(await readStoreBytes(cropBlob)).metadata()).width,
    ).toBeGreaterThan(1600);
    await waitFor(
      "crop thumbnail to finish",
      async () =>
        (
          await db
            .select({ thumbKey: schema.blobs.thumbKey })
            .from(schema.blobs)
            .where(eq(schema.blobs.id, image!.blobId))
        )[0]?.thumbKey !== null,
    );

    const [provenance] = await db
      .select()
      .from(schema.sources)
      .where(eq(schema.sources.importJobId, job.id));
    expect(provenance?.blobId).toBe(source.id);
  }, 90_000);

  it("rotates, bounds, and caches prepared JPEG derivatives", async () => {
    const oriented = await sharp({
      create: { width: 40, height: 80, channels: 3, background: "#0ac81e" },
    })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
    expect(
      await sharp(await vision.prepareVisionImage(oriented)).metadata(),
    ).toMatchObject({
      width: 80,
      height: 40,
      format: "jpeg",
    });
    const large = await solidJpeg(900, 2000, "#5a5ad2");
    expect(
      await sharp(await vision.prepareVisionImage(large)).metadata(),
    ).toMatchObject({
      width: 720,
      height: 1600,
      format: "jpeg",
    });

    const source = await putImage(await solidJpeg(1300, 1300, "#5050c0"));
    let encodes = 0;
    const prepare = async (bytes: Buffer) => {
      encodes += 1;
      return vision.prepareVisionImage(bytes);
    };
    const first = await vision.prepareVisionDataUrl(store, source, prepare);
    const second = await vision.prepareVisionDataUrl(store, source, prepare);
    expect(encodes).toBe(1);
    expect(first.dataUrl).toBe(second.dataUrl);
    const [derivative] = await db
      .select()
      .from(schema.blobDerivatives)
      .where(eq(schema.blobDerivatives.sourceBlobId, source.id));
    expect(derivative.purpose).toBe("vision-prep");
    const [derivativeBlob] = await db
      .select()
      .from(schema.blobs)
      .where(eq(schema.blobs.id, derivative.blobId!));
    expect(
      (await sharp(await readStoreBytes(derivativeBlob)).metadata()).format,
    ).toBe("jpeg");
  });

  it("fails closed with stable keys for configuration, count, decode, and storage errors", async () => {
    expect(() => vision.requireVisionModel(undefined)).toThrow(
      /needs a vision model/i,
    );
    try {
      vision.requireVisionModel(undefined);
    } catch (error) {
      expect(
        (error as { userMessage?: { key: string } }).userMessage?.key,
      ).toBe("inbox:error.visionModelNotConfigured");
    }

    const repeated = await putImage(await solidJpeg(700, 700, "#10a070"));
    const tooMany = await enqueueVisionJob(
      Array.from({ length: 5 }, () => repeated.id),
      false,
    );
    await expect(vision.visionExtractImport(tooMany.id)).rejects.toThrow(
      /at most 4/,
    );
    expect((await readJob(tooMany.id)).recipeId).toBeNull();

    const empty = await enqueueVisionJob([], false);
    await expect(vision.visionExtractImport(empty.id)).rejects.toMatchObject({
      userMessage: { key: "inbox:error.noPhotosToRead" },
    });
    await expect(
      vision.prepareVisionImage(Buffer.from("not an image")),
    ).rejects.toMatchObject({
      userMessage: { key: "inbox:error.photoUnreadable" },
    });

    const missing = await putImage(await solidJpeg(710, 710, "#20a080"));
    await store.delete(missing.backendKey);
    await expect(
      vision.prepareVisionDataUrl(store, missing, vision.prepareVisionImage),
    ).rejects.toMatchObject({
      userMessage: { key: "inbox:error.photoMissing" },
    });
  });
});
