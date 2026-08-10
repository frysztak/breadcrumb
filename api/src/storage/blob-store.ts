import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { Transform, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import { eq } from "drizzle-orm";

import { blobs } from "../db/schema/index.js";
import type { Db } from "../db/client.js";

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
  /** true when the sha256 already existed — the temp file was discarded. */
  deduped: boolean;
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
   * Stores bytes, computing sha256 while writing to a temp location, then
   * moves them to the final content-addressed key. When a blobs row with
   * that sha256 already exists the temp file is discarded and the existing
   * row returned with deduped:true.
   */
  put(input: Buffer | Readable, mime: string): Promise<PutResult>;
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
 * the temp file once it decides (dedupe check) what to do.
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
 * The blobs-row half of `put`, shared by every backend: content-addressed
 * dedupe. Returns the (possibly pre-existing) row id and whether it was new.
 * Unique-violation on sha256 is handled by re-selecting the winner — two
 * concurrent uploads of the same bytes race here and only one row wins.
 */
export async function findOrCreateBlobRow(
  db: Db,
  args: { sha256: string; size: number; mime: string; backendKey: string },
): Promise<{ id: string; deduped: boolean }> {
  const existing = await db
    .select({ id: blobs.id })
    .from(blobs)
    .where(eq(blobs.sha256, args.sha256))
    .limit(1);
  if (existing[0]) return { id: existing[0].id, deduped: true };

  try {
    const [row] = await db
      .insert(blobs)
      .values(args)
      .returning({ id: blobs.id });
    if (row === undefined) throw new Error("blobs insert returned no row");
    return { id: row.id, deduped: false };
  } catch (err) {
    // Only a real sha256-unique race (Postgres 23505) is the dedupe path.
    // Any other insert failure (FK, connection drop, permissions) must
    // propagate even when a row for this hash now exists — treating it as a
    // win would silently mask the error as deduped:true.
    if (!isUniqueViolation(err)) throw err;
    const winner = await db
      .select({ id: blobs.id })
      .from(blobs)
      .where(eq(blobs.sha256, args.sha256))
      .limit(1);
    if (winner[0]) return { id: winner[0].id, deduped: true };
    throw err;
  }
}

/**
 * True only for a Postgres unique-constraint violation (SQLSTATE 23505),
 * which is what a concurrent put of the same bytes races on. Everything else
 * is a real failure and must not be mistaken for a dedupe win.
 */
export function isUniqueViolation(err: unknown): boolean {
  return (err as { code?: string } | null | undefined)?.code === "23505";
}

/** Removes a temp file if it exists (dedupe discard path). */
export async function discardTemp(tempPath: string): Promise<void> {
  await rm(tempPath, { force: true });
}
