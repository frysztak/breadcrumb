import { and, asc, eq, gt, inArray, isNull, notExists } from "drizzle-orm";

import type { Db } from "../db/client.js";
import { blobDerivatives, blobs } from "../db/schema/index.js";
import {
  THUMBNAIL_DERIVATIVE_PURPOSE,
  THUMBNAIL_INPUT_MIME,
  thumbnailJobKey,
  thumbnailTask,
} from "./tasks/thumbnail.js";

export const THUMBNAIL_BACKFILL_BATCH_SIZE = 100;

/**
 * Queues thumbnail work for every eligible source blob in committed keyset
 * batches. Re-running after an interruption is safe: pending queue jobs use
 * stable keys, and finished thumbnail derivatives are excluded by mapping.
 */
export async function enqueueThumbnailBackfill(
  db: Db,
  opts: { batchSize?: number } = {},
): Promise<number> {
  const batchSize = opts.batchSize ?? THUMBNAIL_BACKFILL_BATCH_SIZE;
  if (!Number.isInteger(batchSize) || batchSize < 1) {
    throw new Error("thumbnail backfill batchSize must be a positive integer");
  }

  let afterId: string | undefined;
  let queued = 0;

  for (;;) {
    const missing = await db
      .select({ id: blobs.id })
      .from(blobs)
      .where(
        and(
          isNull(blobs.thumbKey),
          inArray(blobs.mime, [...THUMBNAIL_INPUT_MIME]),
          notExists(
            db
              .select({ blobId: blobDerivatives.blobId })
              .from(blobDerivatives)
              .where(
                and(
                  eq(blobDerivatives.blobId, blobs.id),
                  eq(blobDerivatives.purpose, THUMBNAIL_DERIVATIVE_PURPOSE),
                ),
              ),
          ),
          afterId === undefined ? undefined : gt(blobs.id, afterId),
        ),
      )
      .orderBy(asc(blobs.id))
      .limit(batchSize);
    if (missing.length === 0) return queued;

    await db.transaction(async (tx) => {
      for (const { id: blobId } of missing) {
        await thumbnailTask.enqueue(
          tx,
          { blobId },
          { jobKey: thumbnailJobKey(blobId) },
        );
      }
    });

    queued += missing.length;
    afterId = missing[missing.length - 1]!.id;
  }
}
