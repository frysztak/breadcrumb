import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { Transform, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import { eq, sql } from "drizzle-orm";

import type { Db, DbTx } from "../db/client.js";
import { blobs } from "../db/schema/index.js";

/**
 * Content-addressed blob store interface (TECH_DESIGN T10, raz.11). Two
 * implementations: local filesystem (fs-store.ts, default, zero config) and
 * S3-compatible (s3-store.ts, via @aws-sdk/client-s3). Blobs are keyed by
 * their sha256, so serving is safe to cache immutably and duplicate uploads
 * dedupe to one row for free.
 *
 * The backend key layout is backend-agnostic:
 *
 *   <sha256[0:2]>/<sha256[2:4]>/<sha256>
 *
 * — two levels of two-hex-char directories so a single directory never grows
 * unbounded (a 64-hex sha256 gives 256×256 top-level fan-out).
 */
export interface PutResult {
  /** blobs row id (uuid). */
  id: string;
  sha256: string;
  size: number;
  backendKey: string;
  mime: string;
  thumbKey: string | null;
  /** true when the sha256 already existed. */
  deduped: boolean;
}

/** Runs in the same short transaction as the blob-row insert. */
export interface BlobPutOptions {
  afterRow?: (tx: DbTx, result: PutResult) => Promise<void>;
}

/** Inclusive byte range for ranged reads (video playback). */
export interface BlobRange {
  start: number;
  end: number;
}

export interface BlobHead {
  size: number;
  mime: string;
}

export interface BlobStore {
  /**
   * Stores bytes first, then inserts/dedupes the blob row in a short
   * transaction. `afterRow` runs in that transaction, allowing callers to
   * atomically enqueue work for the row without holding a database connection
   * during filesystem or S3 I/O.
   */
  put(
    input: Buffer | Readable,
    mime: string,
    options?: BlobPutOptions,
  ): Promise<PutResult>;
  /** Streams the stored bytes; null when the key does not exist. */
  get(backendKey: string, range?: BlobRange): Promise<Readable | null>;
  /** Metadata for a stored key; null when it does not exist. */
  head(backendKey: string): Promise<BlobHead | null>;
  /** Removes the object. Deleting a missing key is a no-op. */
  delete(backendKey: string): Promise<void>;
}

/** The content-addressed key layout, shared by every backend. */
export function backendKeyFor(sha256: string): string {
  return `${sha256.slice(0, 2)}/${sha256.slice(2, 4)}/${sha256}`;
}

export function sha256Hex(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

/**
 * Streams `input` to a temp file under `dir`, hashing and counting bytes on
 * the way. Returns the temp path, sha256 and size. The caller moves/deletes
 * the temp file once it decides what to do.
 */
export async function writeToTemp(
  input: Buffer | Readable,
  dir: string,
): Promise<{ tempPath: string; sha256: string; size: number }> {
  await mkdir(dir, { recursive: true });
  const tempPath = path.join(dir, `upload-${randomUUID()}`);
  const hash = createHash("sha256");
  let size = 0;

  if (Buffer.isBuffer(input)) {
    hash.update(input);
    size = input.length;
    await writeFile(tempPath, input);
  } else {
    const hasher = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        hash.update(chunk);
        size += chunk.length;
        cb(null, chunk);
      },
    });
    const out = createWriteStream(tempPath);
    await pipeline(input, hasher, out);
  }

  return { tempPath, sha256: hash.digest("hex"), size };
}

/**
 * The blobs-row half of `put`, shared by every backend. The conflict path
 * updates only sha256 to its same value and returns the winner directly; it
 * never relies on a second SELECT from a possibly stale transaction snapshot.
 */
export async function findOrCreateBlobRow(
  db: Db | DbTx,
  args: { sha256: string; size: number; mime: string; backendKey: string },
): Promise<{
  id: string;
  mime: string;
  thumbKey: string | null;
  deduped: boolean;
}> {
  const existing = await db
    .select({ id: blobs.id, mime: blobs.mime, thumbKey: blobs.thumbKey })
    .from(blobs)
    .where(eq(blobs.sha256, args.sha256))
    .limit(1);
  if (existing[0]) return { ...existing[0], deduped: true };

  // PostgreSQL's xmax is zero for an inserted tuple and nonzero for the
  // DO UPDATE conflict path. Returning it gives us the winner in one
  // statement, including under a non-default transaction isolation level.
  const [row] = await db
    .insert(blobs)
    .values(args)
    .onConflictDoUpdate({
      target: blobs.sha256,
      set: { sha256: sql`excluded.sha256` },
    })
    .returning({
      id: blobs.id,
      mime: blobs.mime,
      thumbKey: blobs.thumbKey,
      deduped: sql<boolean>`xmax <> 0`,
    });
  if (row === undefined) throw new Error("blobs upsert returned no row");
  return row;
}

/**
 * Records a stored object's metadata and optional dependent work together.
 * Object I/O intentionally happens before this function: database locks only
 * cover the row upsert plus `afterRow`, never a 25 MB upload or S3 request.
 */
export async function recordBlobRow(
  db: Db,
  args: { sha256: string; size: number; mime: string; backendKey: string },
  options: BlobPutOptions = {},
): Promise<PutResult> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await db.transaction(async (tx) => {
        const row = await findOrCreateBlobRow(tx, args);
        const result: PutResult = { ...args, ...row };
        await options.afterRow?.(tx, result);
        return result;
      });
    } catch (err) {
      // A non-default SERIALIZABLE/REPEATABLE READ deployment can still ask
      // PostgreSQL to retry a conflicting upsert. This transaction is short
      // and side-effect-free outside the database, so retry it safely.
      if (!isRetryableTransactionError(err) || attempt >= 2) throw err;
    }
  }
}

function isRetryableTransactionError(err: unknown): boolean {
  const code = (err as { code?: string } | null | undefined)?.code;
  return code === "40001" || code === "40P01";
}
