import { eq } from "drizzle-orm";
import sharp from "../../sharp.js";
import { z } from "zod";

import { db, type Db } from "../../db/client.js";
import { blobDerivatives, blobs } from "../../db/schema/index.js";
import { logger } from "../../logger.js";
import type { BlobStore } from "../../storage/blob-store.js";
import { blobStore as defaultBlobStore } from "../../storage/index.js";
import { defineTask } from "../index.js";
import { PermanentError } from "../retry.js";

/** Maximum length of either thumbnail edge, in pixels. */
export const THUMBNAIL_LONG_EDGE = 640;
/** WebP encoder quality for grid thumbnails. */
export const THUMBNAIL_WEBP_QUALITY = 80;
/** Stable blob_derivatives purpose for grid thumbnails. */
export const THUMBNAIL_DERIVATIVE_PURPOSE = "thumbnail";

// HEIC is deliberately absent: the bundled libvips has no HEVC decoder.
export const THUMBNAIL_INPUT_MIME = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
]);

export const thumbnailPayloadSchema = z.object({
  blobId: z.string().uuid(),
});

/** One pending thumbnail job per source blob. */
export function thumbnailJobKey(blobId: string): string {
  return `thumbnail:${blobId}`;
}

/** True only when the stored blob can produce a grid thumbnail here. */
export function needsThumbnail(mime: string, thumbKey: string | null): boolean {
  return thumbKey === null && THUMBNAIL_INPUT_MIME.has(mime);
}

/**
 * Standalone derivative task (TECH_DESIGN T6/T10). It deliberately is not an
 * import-pipeline task: recipe-image uploads need a thumbnail too, and a
 * failed thumbnail must never change an import job's user-facing state.
 */
export const thumbnailTask = defineTask({
  name: "thumbnail",
  schema: thumbnailPayloadSchema,
  run: ({ payload }) => runThumbnail(payload.blobId),
});

export interface ThumbnailOptions {
  store?: BlobStore;
  db?: Db;
}

/** Runs the task body, completing deterministic decode failures without retry. */
export async function runThumbnail(
  blobId: string,
  opts: ThumbnailOptions = {},
): Promise<void> {
  try {
    await thumbnailBlob(blobId, opts);
  } catch (err) {
    // Decode failures are deterministic. Complete this standalone job rather
    // than spending the queue's retry budget on corrupt bytes.
    if (err instanceof PermanentError) {
      logger.warn({ blobId, err }, "thumbnail skipped");
      return;
    }
    throw err;
  }
}

/**
 * Builds one WebP grid derivative and records its object key on the source
 * blob. Tests may inject both storage and database handles to avoid relying
 * on process singletons.
 */
export async function thumbnailBlob(
  blobId: string,
  opts: ThumbnailOptions = {},
): Promise<string | null> {
  const dbHandle = opts.db ?? db;
  const [source] = await dbHandle
    .select({
      backendKey: blobs.backendKey,
      mime: blobs.mime,
      thumbKey: blobs.thumbKey,
    })
    .from(blobs)
    .where(eq(blobs.id, blobId))
    .limit(1);

  if (source === undefined) {
    logger.warn({ blobId }, "thumbnail skipped: source blob not found");
    return null;
  }
  if (source.thumbKey !== null) return source.thumbKey;
  if (!source.mime.startsWith("image/")) {
    // Videos and any future non-image blob types are valid uploads; they do
    // not have a thumbnail yet, but this job must complete successfully.
    logger.debug({ blobId, mime: source.mime }, "thumbnail skipped: non-image");
    return null;
  }
  if (source.mime === "image/heic") {
    // Upload validation rejects new files; this protects historical rows and
    // a backfill from retrying an unsupported format forever.
    logger.warn({ blobId }, "thumbnail skipped: HEIC is unsupported");
    return null;
  }
  if (!THUMBNAIL_INPUT_MIME.has(source.mime)) {
    logger.debug(
      { blobId, mime: source.mime },
      "thumbnail skipped: unsupported image",
    );
    return null;
  }

  const store = opts.store ?? (await defaultBlobStore);
  const original = await readBlobBytes(store, source.backendKey);
  const thumbnail = await createThumbnail(original);
  const stored = await store.put(thumbnail, "image/webp");

  await dbHandle.transaction(async (tx) => {
    await tx
      .update(blobs)
      .set({ thumbKey: stored.backendKey })
      .where(eq(blobs.id, blobId));
    // This mapping distinguishes thumbnail blobs from source blobs without
    // mutating a deduped, independently uploaded blob's thumb_key.
    await tx
      .insert(blobDerivatives)
      .values({
        sourceBlobId: blobId,
        purpose: THUMBNAIL_DERIVATIVE_PURPOSE,
        blobId: stored.id,
      })
      .onConflictDoNothing();
  });

  return stored.backendKey;
}

/**
 * sharp runs libvips work off the event loop. `rotate()` precedes resize so
 * EXIF orientation is applied before calculating the long edge. Sharp only
 * preserves EXIF when .withMetadata() is called; omitting it strips GPS and
 * every other source metadata field from this derivative.
 */
export async function createThumbnail(input: Buffer): Promise<Buffer> {
  try {
    return await sharp(input, { failOn: "none", autoOrient: false })
      .rotate()
      .resize({
        width: THUMBNAIL_LONG_EDGE,
        height: THUMBNAIL_LONG_EDGE,
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({ quality: THUMBNAIL_WEBP_QUALITY })
      .toBuffer();
  } catch {
    throw new PermanentError("uploaded image could not be decoded");
  }
}

async function readBlobBytes(
  store: BlobStore,
  backendKey: string,
): Promise<Buffer> {
  const stream = await store.get(backendKey);
  if (stream === null) {
    throw new Error(
      `thumbnail source blob is missing from storage: ${backendKey}`,
    );
  }
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}
