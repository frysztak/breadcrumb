import { db, pool } from "../db/client.js";
import { enqueueThumbnailBackfill } from "../jobs/thumbnail-backfill.js";
import { logger } from "../logger.js";

// Operator CLI (breadcrumb-raz.15): queue existing thumbnail work in bounded,
// committed batches. A failed later batch does not discard earlier queue rows.
try {
  const queued = await enqueueThumbnailBackfill(db);
  logger.info({ queued }, "thumbnail backfill queued");
} catch (err) {
  logger.error({ err }, "thumbnail backfill failed");
  process.exitCode = 1;
}

await pool.end();
