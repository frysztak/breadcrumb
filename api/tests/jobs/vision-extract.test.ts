import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { PostgreSqlContainer } from "@testcontainers/postgresql";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { eq } from "drizzle-orm";
import type { Runner } from "graphile-worker";
import { run } from "graphile-worker";
import { Client } from "pg";
import type { Pool } from "pg";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import * as schema from "../../src/db/schema/index.js";
/** The client db type (with $client) — caller/state accept Db | DbTx. */
type ClientDb = (typeof import("../../src/db/client.js"))["db"];

/**
 * breadcrumb-2dn.9 acceptance, worker side: the REAL imports.vision_extract
 * task against a live graphile-worker runner, a real fs blob store, and
 * REAL sharp image prep (no mocks). Covers:
 *
 *  - a single photographed card -> draft with title/ingredients/steps in
 *    ONE vision model call (captured request carries image content parts)
 *  - a two-page capture (two blobs) -> ONE recipe, both photos become the
 *    recipe gallery with the first as main image, sources row kind=image
 *  - EXIF orientation: a rotated-90° photo is auto-rotated BEFORE prep
 *  - downscale: long edge capped at 1600px, output is JPEG
 *  - derivative cache: the prepared blob is keyed by (source blob, purpose);
 *    a second prep of the same source does NOT re-encode
 *  - precondition: MODEL_VISION unset -> PermanentError with the
 *    visionModelNotConfigured message (requireVisionModel unit test)
 *  - a 5-photo job fails fast with tooManyPhotos (never silently drops a page)
 *  - ai_usage records the vision call (cost visibility, T15.4 input)
 *
 * Env (DATABASE_URL, BLOB_*, MODEL_*) is set BEFORE any src module loads
 * (the config snapshot is taken at import) — same pattern as fetch.test.ts.
 */

const VISION_DRAFT = {
  title: "Pierogi babci",
  language: "pl",
  servings: null,
  notes: null,
  ingredients: [{ rawText: "500 g mąki" }, { rawText: "2 jajka" }],
  steps: [{ text: "Zagnieć ciasto." }, { text: "Ugotuj pierogi." }],
};

const PARSE_LINES = {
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
};

/** match_foods' batched suggestion response (zero food rows in the test DB
 * => every parsed line is a "suggest names" decision for the cheap model). */
const CHEAP_SUGGESTIONS = {
  decisions: [
    { line: 1, decision: { decision: "suggest", names: ["mąka pszenna"] } },
    { line: 2, decision: { decision: "suggest", names: ["jajko"] } },
  ],
};

/** A replay provider that CAPTURES every chat request (so the test can
 * prove the vision call carried the images) and answers by index. */
class CapturingReplayProvider {
  readonly requests: Array<import("../../src/ai/provider.js").ChatRequest> = [];

  private idx = 0;

  constructor(
    private readonly responses: Array<
      import("../../src/ai/provider.js").ChatResponse
    >,
  ) {}

  async chat(
    req: import("../../src/ai/provider.js").ChatRequest,
  ): Promise<import("../../src/ai/provider.js").ChatResponse> {
    this.requests.push(req);
    const response = this.responses[this.idx++];
    if (response === undefined) {
      throw new Error(`fixture exhausted at index ${this.idx - 1}`);
    }
    return response;
  }

  async embed(): Promise<import("../../src/ai/provider.js").EmbedResponse> {
    throw new Error("embed not expected in vision tests");
  }
}

let container: StartedPostgreSqlContainer;
let db: ClientDb;
let pool: Pool;
let runner: Runner;
let listener: Client;
let jobs: typeof import("../../src/jobs/index.js");
let vision: typeof import("../../src/jobs/tasks/vision-extract.js");
let store: import("../../src/storage/blob-store.js").BlobStore;
let provider: CapturingReplayProvider;
let blobRoot: string;
let userSeq = 0;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(
  desc: string,
  fn: () => Promise<boolean>,
  timeoutMs = 30_000,
  intervalMs = 100,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await sleep(intervalMs);
  }
  throw new Error(`timed out waiting for: ${desc}`);
}

async function uniqueUser() {
  userSeq += 1;
  const [row] = await db
    .insert(schema.users)
    .values({
      email: `vision-${Date.now()}-${userSeq}@example.com`,
      passwordHash: "h",
      displayName: "Vision",
    })
    .returning({ id: schema.users.id });
  return row!;
}

/** Stores a JPEG in the blob store and returns its blobs row. */
async function putImage(jpeg: Buffer) {
  const { id } = await store.put(jpeg, "image/jpeg");
  const [row] = await db
    .select()
    .from(schema.blobs)
    .where(eq(schema.blobs.id, id));
  return row!;
}

/** Job row + vision task enqueued + import_job_blobs rows in ONE
 * transaction (the ingest contract, image flavour). */
async function enqueueVisionJob(
  blobIds: string[],
  opts: { translate?: boolean; enqueue?: boolean } = {},
) {
  const user = await uniqueUser();
  const job = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(schema.importJobs)
      .values({
        createdByUserId: user.id,
        inputKind: "image",
        inputRef: "card.jpg",
        blobId: blobIds[0]!,
        step: "vision_extract",
        translate: opts.translate ?? false,
      })
      .returning();
    if (opts.enqueue ?? true) {
      await jobs.enqueue(tx, "imports.vision_extract", {
        importJobId: row!.id,
      });
    }
    if (blobIds.length > 0) {
      await tx.insert(schema.importJobBlobs).values(
        blobIds.map((blobId, position) => ({
          importJobId: row!.id,
          blobId,
          position,
        })),
      );
    }
    return row!;
  });
  return job;
}

async function readJob(id: string) {
  const [row] = await db
    .select()
    .from(schema.importJobs)
    .where(eq(schema.importJobs.id, id))
    .limit(1);
  return row!;
}

/** Solid JPEGs big enough to exercise downscaling (long edge > 1600). */
async function solidJpeg(
  width: number,
  height: number,
  color: { r: number; g: number; b: number },
): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: color },
  })
    .jpeg()
    .toBuffer();
}

let jpegA: Buffer;
let jpegB: Buffer;

beforeAll(async () => {
  container = await new PostgreSqlContainer(
    "tensorchord/vchord-postgres:pg18-v1.1.1",
  ).start();

  process.env.DATABASE_URL = container.getConnectionUri();
  blobRoot = mkdtempSync(path.join(tmpdir(), "breadcrumb-vision-blobs-"));
  process.env.BLOB_BACKEND = "fs";
  process.env.BLOB_FS_ROOT = blobRoot;
  process.env.MODEL_VISION = "fixture-vision";
  process.env.MODEL_EXTRACTION = "fixture-extraction";
  // match_foods' zero-candidate suggestion call (2dn.22) uses the cheap
  // model; the test DB has no foods, so every parsed line goes there.
  process.env.MODEL_CHEAP = "fixture-cheap";

  ({ db, pool } = await import("../../src/db/client.js"));
  const { runMigrations } = await import("../../src/db/migrate.js");
  await runMigrations();
  const { seedUnits } = await import("../../src/db/seed/units.js");
  await seedUnits(db);

  jobs = await import("../../src/jobs/index.js");
  await import("../../src/jobs/tasks/index.js"); // registers the real tasks
  vision = await import("../../src/jobs/tasks/vision-extract.js");

  const { createBlobStore } = await import("../../src/storage/index.js");
  store = await createBlobStore(db, { backend: "fs", fsRoot: blobRoot });

  const { _setProviderForTests } = await import("../../src/ai/client.js");
  provider = new CapturingReplayProvider([
    // 0: the vision call (single-photo test).
    {
      content: JSON.stringify(VISION_DRAFT),
      model: "fixture-vision",
      promptTokens: 1500,
      completionTokens: 200,
    },
    // 1: parse_ingredients for the single-photo test (pl, 2 lines).
    {
      content: JSON.stringify(PARSE_LINES),
      model: "fixture-extraction",
      promptTokens: 100,
      completionTokens: 100,
    },
    // 2: match_foods suggestion batch for the single-photo test.
    {
      content: JSON.stringify(CHEAP_SUGGESTIONS),
      model: "fixture-cheap",
      promptTokens: 50,
      completionTokens: 50,
    },
    // 3: the vision call (two-page test).
    {
      content: JSON.stringify(VISION_DRAFT),
      model: "fixture-vision",
      promptTokens: 3000,
      completionTokens: 200,
    },
    // 4: parse_ingredients for the two-page test.
    {
      content: JSON.stringify(PARSE_LINES),
      model: "fixture-extraction",
      promptTokens: 100,
      completionTokens: 100,
    },
    // 5: match_foods suggestion batch for the two-page test.
    {
      content: JSON.stringify(CHEAP_SUGGESTIONS),
      model: "fixture-cheap",
      promptTokens: 50,
      completionTokens: 50,
    },
  ]);
  _setProviderForTests(provider);

  jpegA = await solidJpeg(2400, 1200, { r: 200, g: 60, b: 40 });
  jpegB = await solidJpeg(900, 2000, { r: 40, g: 120, b: 200 });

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
  listener.on("notification", () => {
    // Events are asserted via job rows in this file; the LISTEN keeps the
    // bridge path exercised like the API does.
  });
}, 240_000);

afterAll(async () => {
  await listener.end();
  await runner.stop().catch(() => {});
  await pool.end();
  await container.stop();
  rmSync(blobRoot, { recursive: true, force: true });
}, 60_000);

describe("imports.vision_extract — a photographed card (acceptance)", () => {
  it("turns one photo into a draft with title/ingredients/steps in ONE model call, records usage, chains to needs_review", async () => {
    const blob = await putImage(jpegA);
    const job = await enqueueVisionJob([blob.id]);

    await waitFor(
      "vision job to finish the pipeline at needs_review",
      async () => (await readJob(job.id)).status === "needs_review",
    );

    const row = await readJob(job.id);
    expect(row).toMatchObject({
      status: "needs_review",
      step: "dedupe",
      attempts: 1,
      // Non-url captures carry no fetch extraction path.
      extractionPath: null,
    });

    // ONE model call for the draft, carrying the image as a content part.
    const visionCall = provider.requests.find(
      (req) => req.model === "fixture-vision",
    );
    expect(visionCall).toBeDefined();
    const content = visionCall!.messages[1]!.content;
    expect(Array.isArray(content)).toBe(true);
    const parts = content as Array<{
      type: string;
      image_url?: { url: string };
    }>;
    expect(parts.filter((p) => p.type === "image_url")).toHaveLength(1);
    const text = parts.find((p) => p.type === "text");
    expect(String((text as unknown as { text: string }).text)).toContain(
      "photographed recipe card",
    );
    expect(
      provider.requests.filter((r) => r.model === "fixture-vision"),
    ).toHaveLength(1);

    // The draft persisted exactly as the structure step would.
    const recipes = await db
      .select()
      .from(schema.recipes)
      .where(eq(schema.recipes.id, row.recipeId!));
    expect(recipes).toHaveLength(1);
    expect(recipes[0]).toMatchObject({
      title: "Pierogi babci",
      language: "pl",
      servings: null,
      state: "draft",
    });

    const steps = await db
      .select()
      .from(schema.steps)
      .where(eq(schema.steps.recipeId, recipes[0]!.id))
      .orderBy(schema.steps.position);
    expect(steps.map((s) => s.text)).toEqual([
      "Zagnieć ciasto.",
      "Ugotuj pierogi.",
    ]);

    const lines = await db
      .select()
      .from(schema.ingredientLines)
      .where(eq(schema.ingredientLines.recipeId, recipes[0]!.id))
      .orderBy(schema.ingredientLines.position);
    expect(lines.map((l) => l.rawText)).toEqual(["500 g mąki", "2 jajka"]);

    // Provenance: an image source linked to the job and the recipe.
    const sources = await db
      .select()
      .from(schema.sources)
      .where(eq(schema.sources.importJobId, job.id));
    expect(sources).toHaveLength(1);
    expect(sources[0]).toMatchObject({
      kind: "image",
      blobId: blob.id,
      recipeId: recipes[0]!.id,
      contentSha256: blob.sha256,
    });

    // The photo becomes the recipe gallery with main image = first photo.
    const images = await db
      .select()
      .from(schema.recipeImages)
      .where(eq(schema.recipeImages.recipeId, recipes[0]!.id))
      .orderBy(schema.recipeImages.position);
    expect(images).toHaveLength(1);
    expect(images[0]!.blobId).toBe(blob.id);
    expect(recipes[0]!.mainImageId).toBe(images[0]!.id);

    // The prepared derivative exists and is content-addressed to the source.
    const derivatives = await db
      .select()
      .from(schema.blobDerivatives)
      .where(eq(schema.blobDerivatives.sourceBlobId, blob.id));
    expect(derivatives).toHaveLength(1);
    expect(derivatives[0]!.purpose).toBe("vision-prep");
    const derivativeBlob = await db
      .select()
      .from(schema.blobs)
      .where(eq(schema.blobs.id, derivatives[0]!.blobId!));
    expect(derivativeBlob).toHaveLength(1);
    expect(derivativeBlob[0]!.mime).toBe("image/jpeg");
    expect(derivativeBlob[0]!.size).toBeLessThan(jpegA.length);
    const derivativeMeta = await sharp(
      await readStoreBytes(derivativeBlob[0]!),
    ).metadata();
    expect(derivativeMeta.width).toBe(1600);

    // Cost visibility: the vision call is in ai_usage with its tokens.
    const usage = await db
      .select()
      .from(schema.aiUsage)
      .where(eq(schema.aiUsage.jobId, job.id));
    expect(usage.some((u) => u.task === "vision")).toBe(true);
    const visionUsage = usage.find((u) => u.task === "vision")!;
    expect(visionUsage.model).toBe("fixture-vision");
    expect(visionUsage.promptTokens).toBe(1500);
    expect(visionUsage.completionTokens).toBe(200);
  }, 90_000);

  it("a two-page spread (two blobs) produces ONE recipe with both photos in order", async () => {
    const page1 = await putImage(jpegA);
    const page2 = await putImage(jpegB);
    const job = await enqueueVisionJob([page1.id, page2.id]);

    await waitFor(
      "two-page job to finish at needs_review",
      async () => (await readJob(job.id)).status === "needs_review",
    );

    const row = await readJob(job.id);
    const recipes = await db
      .select()
      .from(schema.recipes)
      .where(eq(schema.recipes.id, row.recipeId!));
    // ONE recipe for the whole capture.
    expect(recipes).toHaveLength(1);

    const images = await db
      .select()
      .from(schema.recipeImages)
      .where(eq(schema.recipeImages.recipeId, recipes[0]!.id))
      .orderBy(schema.recipeImages.position);
    expect(images.map((i) => i.blobId)).toEqual([page1.id, page2.id]);
    expect(recipes[0]!.mainImageId).toBe(images[0]!.id);

    // ONE vision call carrying BOTH pages, told they are one recipe.
    const visionCalls = provider.requests.filter(
      (req) => req.model === "fixture-vision",
    );
    const secondCall = visionCalls[1];
    expect(secondCall).toBeDefined();
    const content = secondCall!.messages[1]!.content;
    const parts = content as Array<{ type: string; text?: string }>;
    expect(parts.filter((p) => p.type === "image_url")).toHaveLength(2);
    const text = parts.find((p) => p.type === "text");
    expect(String(text!.text)).toContain("pages of ONE recipe");
    expect(String(text!.text)).toContain("page 1 of 2");
  }, 90_000);
});

describe("imports.vision_extract — image prep (acceptance)", () => {
  it("EXIF-rotates before downscaling: an orientation-6 photo comes out upright", async () => {
    // 40x80 stored, tagged orientation 6 (rotate 90° CW): correct display
    // is 80x40. Prep must apply the rotation.
    const rotatedSource = await sharp({
      create: {
        width: 40,
        height: 80,
        channels: 3,
        background: { r: 10, g: 200, b: 30 },
      },
    })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const prepared = await vision.prepareVisionImage(rotatedSource);
    const meta = await sharp(prepared).metadata();
    expect(meta.width).toBe(80);
    expect(meta.height).toBe(40);
    expect(meta.format).toBe("jpeg");
  });

  it("downscales the long edge to 1600 and re-encodes as JPEG", async () => {
    const prepared = await vision.prepareVisionImage(jpegB); // 900x2000
    const meta = await sharp(prepared).metadata();
    expect(meta.format).toBe("jpeg");
    expect(meta.width).toBe(720); // 2000 -> 1600 long edge, 900 -> 720
    expect(meta.height).toBe(1600);
  });

  it("caches the prepared derivative: the second prep of the same source does NOT re-encode", async () => {
    // A UNIQUE image: content addressing shares blob rows across tests, so
    // reusing jpegA here would hit the derivative cached by the pipeline
    // tests above (that is the feature working — but not this test's proof).
    const unique = await solidJpeg(1300, 1300, { r: 90, g: 90, b: 210 });
    const { id: blobId } = await store.put(unique, "image/jpeg");
    const [blob] = await db
      .select()
      .from(schema.blobs)
      .where(eq(schema.blobs.id, blobId));

    let encodes = 0;
    const countingPrepare = async (buf: Buffer) => {
      encodes += 1;
      return vision.prepareVisionImage(buf);
    };

    const first = await vision.prepareVisionDataUrl(
      store,
      { id: blob!.id, backendKey: blob!.backendKey },
      countingPrepare,
    );
    const second = await vision.prepareVisionDataUrl(
      store,
      { id: blob!.id, backendKey: blob!.backendKey },
      countingPrepare,
    );

    expect(encodes).toBe(1);
    expect(first.dataUrl).toBe(second.dataUrl);
    const derivatives = await db
      .select()
      .from(schema.blobDerivatives)
      .where(eq(schema.blobDerivatives.sourceBlobId, blob!.id));
    expect(derivatives).toHaveLength(1);
  });
});

describe("imports.vision_extract — failure mapping", () => {
  it("MODEL_VISION unset -> PermanentError with the visionModelNotConfigured message (issue step 1)", () => {
    expect(() => vision.requireVisionModel(undefined)).toThrowError(
      "Image import needs a vision model. Ask your instance admin to configure MODEL_VISION.",
    );
    try {
      vision.requireVisionModel(undefined);
    } catch (err) {
      const perm = err as { userMessage?: { key: string } };
      expect(perm.userMessage?.key).toBe(
        "inbox:error.visionModelNotConfigured",
      );
    }
    expect(() => vision.requireVisionModel("fixture-vision")).not.toThrow();
  });

  it("a capture with more than 4 photos fails fast — never silently drop a page", async () => {
    const blobIds: string[] = [];
    for (let i = 0; i < 5; i++) {
      const { id } = await store.put(jpegA, "image/jpeg");
      blobIds.push(id);
    }
    const job = await enqueueVisionJob(blobIds, { enqueue: false });

    await expect(vision.visionExtractImport(job.id)).rejects.toThrowError(
      "this import has 5 photos; image import supports at most 4",
    );
    // No recipe, no sources row, no derivative work for the doomed job.
    const row = await readJob(job.id);
    expect(row.recipeId).toBeNull();
    expect(
      await db
        .select()
        .from(schema.sources)
        .where(eq(schema.sources.importJobId, job.id)),
    ).toHaveLength(0);
  });

  it("a job with no photo blobs fails with the noPhotosToRead key (raz.25: every error translates)", async () => {
    const job = await enqueueVisionJob([], { enqueue: false });
    try {
      await vision.visionExtractImport(job.id);
      expect.unreachable("must reject a job without photo blobs");
    } catch (err) {
      expect((err as Error).message).toBe("this import has no photos to read");
      expect((err as { userMessage?: { key: string } }).userMessage?.key).toBe(
        "inbox:error.noPhotosToRead",
      );
    }
  });

  it("an undecodable photo fails with the photoUnreadable key (raz.25)", async () => {
    try {
      await vision.prepareVisionImage(Buffer.from("not an image"));
      expect.unreachable("prepareVisionImage must reject undecodable bytes");
    } catch (err) {
      expect((err as Error).message).toBe(
        "one of the uploaded photos could not be read as an image",
      );
      expect((err as { userMessage?: { key: string } }).userMessage?.key).toBe(
        "inbox:error.photoUnreadable",
      );
    }
  });

  it("a photo missing from storage fails with the photoMissing key (raz.25)", async () => {
    // Unique image: content addressing shares blob rows across tests, and
    // this test DELETES the stored bytes — never a pipeline-test blob.
    const unique = await solidJpeg(700, 700, { r: 10, g: 200, b: 120 });
    const { id: blobId } = await store.put(unique, "image/jpeg");
    const [blob] = await db
      .select()
      .from(schema.blobs)
      .where(eq(schema.blobs.id, blobId));
    await store.delete(blob!.backendKey);

    try {
      await vision.prepareVisionDataUrl(
        store,
        { id: blob!.id, backendKey: blob!.backendKey },
        vision.prepareVisionImage,
      );
      expect.unreachable("must reject a photo missing from storage");
    } catch (err) {
      expect((err as Error).message).toBe(
        "the uploaded photo is no longer in storage",
      );
      expect((err as { userMessage?: { key: string } }).userMessage?.key).toBe(
        "inbox:error.photoMissing",
      );
    }
  });
});

/** Reads a stored blob's bytes back (fs store get stream -> buffer). */
async function readStoreBytes(blob: typeof schema.blobs.$inferSelect) {
  const stream = await store.get(blob.backendKey);
  const chunks: Buffer[] = [];
  for await (const chunk of stream!) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}
