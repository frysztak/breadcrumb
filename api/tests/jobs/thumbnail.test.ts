import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { and, eq } from "drizzle-orm";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import * as schema from "../../src/db/schema/index.js";
import { useRollback, useTestDb, type Db } from "../harness/db.js";

useRollback();

let db: Db;
let store: import("../../src/storage/blob-store.js").BlobStore;
let thumbnail: typeof import("../../src/jobs/tasks/thumbnail.js");
let root: string;

beforeAll(async () => {
  ({ db } = await useTestDb());
  root = mkdtempSync(path.join(tmpdir(), "breadcrumb-thumbnail-"));
  const { createBlobStore } = await import("../../src/storage/index.js");
  store = await createBlobStore(db, { backend: "fs", fsRoot: root });
  thumbnail = await import("../../src/jobs/tasks/thumbnail.js");
}, 180_000);

afterAll(() => rmSync(root, { recursive: true, force: true }));

async function blobFor(id: string) {
  const [blob] = await db
    .select()
    .from(schema.blobs)
    .where(eq(schema.blobs.id, id));
  expect(blob).toBeDefined();
  return blob!;
}

async function bytesFor(backendKey: string): Promise<Buffer> {
  const stream = await store.get(backendKey);
  expect(stream).not.toBeNull();
  const chunks: Buffer[] = [];
  for await (const chunk of stream!) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

describe("thumbnail task (raz.15)", () => {
  it("rotates an EXIF-6 photo, bounds its long edge, emits WebP, and strips metadata", async () => {
    // Raw pixels are landscape; EXIF orientation 6 displays this as a portrait.
    const source = await sharp({
      create: { width: 4000, height: 2000, channels: 3, background: "#c84a2d" },
    })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const stored = await store.put(source, "image/jpeg");

    await thumbnail.thumbnailBlob(stored.id, { store });

    const original = await blobFor(stored.id);
    expect(original.thumbKey).not.toBeNull();
    const metadata = await sharp(await bytesFor(original.thumbKey!)).metadata();
    expect(metadata).toMatchObject({
      format: "webp",
      width: 320,
      height: 640,
    });
    // No .withMetadata() call in createThumbnail: EXIF (including GPS) is
    // absent from the derivative, and the orientation was baked into pixels.
    expect(metadata.exif).toBeUndefined();
    expect(metadata.orientation).toBeUndefined();
    const [derivative] = await db
      .select()
      .from(schema.blobs)
      .where(eq(schema.blobs.backendKey, original.thumbKey!));
    // A stable derivative mapping prevents backfill from thumbnailing this
    // thumbnail again without mutating a separately deduped source blob.
    expect(derivative?.thumbKey).toBeNull();
    expect(
      await db
        .select({ blobId: schema.blobDerivatives.blobId })
        .from(schema.blobDerivatives)
        .where(
          and(
            eq(schema.blobDerivatives.sourceBlobId, stored.id),
            eq(schema.blobDerivatives.purpose, "thumbnail"),
          ),
        ),
    ).toEqual([{ blobId: derivative!.id }]);
  });

  it("completes a corrupt image without consuming retry attempts", async () => {
    const stored = await store.put(
      Buffer.from("magic bytes were valid at upload but the image is corrupt"),
      "image/jpeg",
    );

    await expect(
      thumbnail.runThumbnail(stored.id, { store, db }),
    ).resolves.toBeUndefined();

    expect((await blobFor(stored.id)).thumbKey).toBeNull();
  });

  it("skips historical HEIC blobs without failing the task", async () => {
    const source = readFileSync(
      new URL("../fixtures/images/thumbnail.heic", import.meta.url),
    );
    const stored = await store.put(source, "image/heic");

    await expect(
      thumbnail.thumbnailBlob(stored.id, { store }),
    ).resolves.toBeNull();

    expect((await blobFor(stored.id)).thumbKey).toBeNull();
  });

  it("completes without a thumbnail for non-image blobs", async () => {
    const stored = await store.put(Buffer.from("not an image"), "video/mp4");

    await expect(
      thumbnail.thumbnailBlob(stored.id, { store }),
    ).resolves.toBeNull();

    expect((await blobFor(stored.id)).thumbKey).toBeNull();
  });
});
