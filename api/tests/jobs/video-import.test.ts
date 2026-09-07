import { mkdtempSync, rmSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { eq } from "drizzle-orm";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import * as schema from "../../src/db/schema/index.js";
import type { BlobStore } from "../../src/storage/blob-store.js";
import { useRollback, useTestDb, type Db } from "../harness/db.js";
import {
  enqueuedForJob,
  installGraphileWorkerSchema,
  registerImportTasks,
} from "../harness/queue.js";

useRollback();

let db: Db;
let store: BlobStore;
let makeUser: (typeof import("../harness/factories.js"))["makeUser"];
let videoFetchImport: (typeof import("../../src/jobs/tasks/video-fetch.js"))["videoFetchImport"];
let transcribeVideoImport: (typeof import("../../src/jobs/tasks/transcribe.js"))["transcribeVideoImport"];
const blobRoot = mkdtempSync(path.join(tmpdir(), "breadcrumb-video-test-"));
const fixtureRoot = mkdtempSync(path.join(tmpdir(), "breadcrumb-video-input-"));

beforeAll(async () => {
  ({ db } = await useTestDb({
    env: {
      MODEL_TRANSCRIPTION: "fixture-transcription",
      TRANSCRIPTION_BASE_URL: "http://transcription.example/v1",
    },
  }));
  await installGraphileWorkerSchema();
  await registerImportTasks();
  ({ makeUser } = await import("../harness/factories.js"));
  ({ videoFetchImport } = await import("../../src/jobs/tasks/video-fetch.js"));
  ({ transcribeVideoImport } =
    await import("../../src/jobs/tasks/transcribe.js"));
  const { createFsStore } = await import("../../src/storage/fs-store.js");
  store = createFsStore(db, blobRoot);
}, 180_000);

afterAll(() => {
  rmSync(blobRoot, { recursive: true, force: true });
  rmSync(fixtureRoot, { recursive: true, force: true });
});

async function videoJob(inputRef = "https://www.instagram.com/reel/RECIPE_1/") {
  const user = await makeUser(db, {
    email: `video-${crypto.randomUUID()}@example.com`,
  });
  const [job] = await db
    .insert(schema.importJobs)
    .values({
      createdByUserId: user.id,
      inputKind: "video",
      inputRef,
      status: "running",
      step: "video_fetch",
      attempts: 1,
      translate: false,
    })
    .returning();
  return job!;
}

describe("social video pipeline branch", () => {
  it("persists source media before transcription, then merges caption and speech", async () => {
    const job = await videoJob();
    const videoPath = path.join(fixtureRoot, `${job.id}.mp4`);
    const audioPath = path.join(fixtureRoot, `${job.id}.mp3`);
    const thumbnailPath = path.join(fixtureRoot, `${job.id}.jpg`);
    await Promise.all([
      writeFile(videoPath, Buffer.from("fixture mp4 source")),
      writeFile(audioPath, Buffer.from("fixture mp3 audio")),
      sharp({
        create: {
          width: 400,
          height: 600,
          channels: 3,
          background: "#d97757",
        },
      })
        .jpeg()
        .toFile(thumbnailPath),
    ]);
    let downloadCalls = 0;

    await videoFetchImport(job.id, {
      store,
      downloader: async (url, consume) => {
        downloadCalls += 1;
        expect(url).toBe(job.inputRef);
        return consume({
          videoPath,
          audioPath,
          thumbnailPath,
          metadata: {
            id: "RECIPE_1",
            title: "Quick flatbread",
            caption: "Ingredients: 200 g flour, 120 ml water, 1 tsp salt.",
            durationSeconds: 42,
            webpageUrl: "https://www.instagram.com/reel/RECIPE_1/",
            uploader: "Recipe Cook",
            uploaderId: "123",
            channel: "recipe.cook",
            hasAudio: true,
          },
        });
      },
    });

    const [fetchedJob] = await db
      .select()
      .from(schema.importJobs)
      .where(eq(schema.importJobs.id, job.id));
    expect(fetchedJob).toMatchObject({
      step: "transcribe",
      blobId: expect.any(String),
    });
    const [source] = await db
      .select()
      .from(schema.sources)
      .where(eq(schema.sources.importJobId, job.id));
    expect(source).toMatchObject({
      kind: "video",
      url: "https://www.instagram.com/reel/RECIPE_1/",
      blobId: fetchedJob!.blobId,
      readerText: expect.stringContaining("Instagram caption:"),
      structuredData: expect.objectContaining({
        platform: "instagram",
        id: "RECIPE_1",
        hasAudio: true,
      }),
    });
    expect(source!.contentSha256).toMatch(/^[0-9a-f]{64}$/);
    const [poster] = await db
      .select()
      .from(schema.sourceImages)
      .where(eq(schema.sourceImages.sourceId, source!.id));
    expect(poster).toMatchObject({ position: 0, blobId: expect.any(String) });

    const [derivative] = await db
      .select()
      .from(schema.blobDerivatives)
      .where(eq(schema.blobDerivatives.sourceBlobId, fetchedJob!.blobId!));
    expect(derivative).toMatchObject({
      purpose: "video-transcription-audio",
      blobId: expect.any(String),
    });
    expect(await enqueuedForJob(db, "imports.transcribe", job.id)).toBe(1);

    let transcribeCalls = 0;
    await transcribeVideoImport(job.id, {
      store,
      provider: {
        transcribe: async (request) => {
          transcribeCalls += 1;
          expect(request.audio).toEqual(Buffer.from("fixture mp3 audio"));
          return {
            text: "Mix everything, rest ten minutes, then cook in a dry pan.",
            model: request.model,
            inputTokens: 20,
            outputTokens: 12,
          };
        },
      },
    });

    const [transcribedJob] = await db
      .select()
      .from(schema.importJobs)
      .where(eq(schema.importJobs.id, job.id));
    expect(transcribedJob).toMatchObject({ step: "structure" });
    const [transcribedSource] = await db
      .select()
      .from(schema.sources)
      .where(eq(schema.sources.id, source!.id));
    expect(transcribedSource!.readerText).toContain(
      "Instagram caption:\nIngredients: 200 g flour",
    );
    expect(transcribedSource!.readerText).toContain(
      "Spoken audio transcript:\nMix everything",
    );
    expect(downloadCalls).toBe(1);
    expect(transcribeCalls).toBe(1);

    const [usage] = await db
      .select()
      .from(schema.aiUsage)
      .where(eq(schema.aiUsage.jobId, job.id));
    expect(usage).toMatchObject({
      task: "transcription",
      model: "fixture-transcription",
      promptTokens: 20,
      completionTokens: 12,
    });
  });

  it("infers YouTube provenance for a legacy downloader result", async () => {
    const job = await videoJob("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    const videoPath = path.join(fixtureRoot, `${job.id}-youtube.mp4`);
    await writeFile(videoPath, Buffer.from("fixture mp4 source"));

    await videoFetchImport(job.id, {
      store,
      downloader: async (url, consume) => {
        expect(url).toBe(job.inputRef);
        return consume({
          videoPath,
          audioPath: null,
          thumbnailPath: null,
          // Older downloader seams did not carry platform in metadata. The
          // job URL still lets persistence assign the correct provenance.
          metadata: {
            id: "dQw4w9WgXcQ",
            title: "Recipe video",
            caption: "Ingredients: 2 eggs.",
            durationSeconds: 30,
            webpageUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            uploader: "Recipe Cook",
            uploaderId: "channel",
            channel: "Recipe Cook",
            hasAudio: false,
          },
        });
      },
    });

    const [source] = await db
      .select()
      .from(schema.sources)
      .where(eq(schema.sources.importJobId, job.id));
    expect(source).toMatchObject({
      kind: "video",
      structuredData: expect.objectContaining({ platform: "youtube" }),
      readerText: "YouTube description:\nIngredients: 2 eggs.",
    });
  });

  it("skips the model for a caption-only video", async () => {
    const job = await videoJob();
    const [video] = await db
      .insert(schema.blobs)
      .values({
        sha256: "b".repeat(64),
        size: 10,
        mime: "video/mp4",
        backendKey: "missing/not-read",
      })
      .returning();
    const [source] = await db
      .insert(schema.sources)
      .values({
        kind: "video",
        importJobId: job.id,
        blobId: video!.id,
        structuredData: {
          platform: "instagram",
          id: "CAPTION_ONLY",
          caption: "1 tomato. Slice and season.",
          hasAudio: false,
        },
      })
      .returning();
    await db
      .update(schema.importJobs)
      .set({ step: "transcribe", blobId: video!.id })
      .where(eq(schema.importJobs.id, job.id));

    await transcribeVideoImport(job.id, {
      store,
      provider: {
        transcribe: () =>
          Promise.reject(new Error("caption-only must not call STT")),
      },
    });

    const [saved] = await db
      .select()
      .from(schema.sources)
      .where(eq(schema.sources.id, source!.id));
    expect(saved!.readerText).toBe(
      "Instagram caption:\n1 tomato. Slice and season.",
    );
  });
});
