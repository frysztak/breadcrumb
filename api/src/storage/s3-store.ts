import { createReadStream } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Readable } from "node:stream";

import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  type S3ClientConfig,
} from "@aws-sdk/client-s3";
import { eq } from "drizzle-orm";

import type { Db } from "../db/client.js";
import { blobs } from "../db/schema/index.js";
import {
  backendKeyFor,
  discardTemp,
  findOrCreateBlobRow,
  writeToTemp,
  type BlobHead,
  type BlobStore,
  type PutResult,
} from "./blob-store.js";

export interface S3StoreOptions {
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
}

const NO_SUCH_KEY = "NoSuchKey";
const NO_SUCH_BUCKET = "NoSuchBucket";
const NOT_FOUND = "NotFound";
const BUCKET_ALREADY_EXISTS = "BucketAlreadyExists";
const BUCKET_ALREADY_OWNED = "BucketAlreadyOwnedByYou";

/**
 * S3-compatible backend (raz.11) via @aws-sdk/client-s3. Works against any
 * S3-compatible object store that speaks signature v4 + path-style requests
 * — RustFS, Garage, Backblaze B2. forcePathStyle is always on: bucket
 * host-style DNS only works for public buckets and is a footgun behind a
 * custom endpoint.
 */
export async function createS3Store(
  db: Db,
  options: S3StoreOptions,
): Promise<BlobStore> {
  const clientConfig: S3ClientConfig = {
    region: options.region,
    endpoint: options.endpoint,
    credentials: {
      accessKeyId: options.accessKeyId,
      secretAccessKey: options.secretAccessKey,
    },
    forcePathStyle: true,
  };
  const client = new S3Client(clientConfig);
  const { bucket } = options;

  await client.send(new CreateBucketCommand({ Bucket: bucket })).catch(
    (err: unknown) => {
      const code = (err as { name?: string }).name ?? "";
      if (code !== BUCKET_ALREADY_EXISTS && code !== BUCKET_ALREADY_OWNED) {
        throw err;
      }
    },
  );

  const keyPath = (backendKey: string) => backendKey;

  return {
    async put(input, mime): Promise<PutResult> {
      const { tempPath, sha256, size } = await writeToTemp(
        input,
        path.join(tmpdir(), "breadcrumb-uploads"),
      );
      const backendKey = backendKeyFor(sha256);

      const row = await findOrCreateBlobRow(db, {
        sha256,
        size,
        mime,
        backendKey,
      });
      if (row.deduped) {
        await discardTemp(tempPath);
        return { id: row.id, sha256, size, backendKey, deduped: true };
      }

      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: keyPath(backendKey),
          Body: createReadStream(tempPath),
          ContentLength: size,
          ContentType: mime,
        }),
      );
      await rm(tempPath, { force: true });
      return { id: row.id, sha256, size, backendKey, deduped: false };
    },

    async get(backendKey, range): Promise<Readable | null> {
      try {
        const res = await client.send(
          new GetObjectCommand({
            Bucket: bucket,
            Key: keyPath(backendKey),
            ...(range
              ? { Range: `bytes=${range.start}-${range.end}` }
              : {}),
          }),
        );
        // In the node runtime the SDK streams via an async iterable or a
        // Readable; both satisfy the Readable interface consumers need.
        return res.Body as unknown as Readable;
      } catch (err) {
        if (isMissing(err)) return null;
        throw err;
      }
    },

    async head(backendKey): Promise<BlobHead | null> {
      let size: number;
      try {
        const res = await client.send(
          new HeadObjectCommand({ Bucket: bucket, Key: keyPath(backendKey) }),
        );
        size = res.ContentLength ?? -1;
      } catch (err) {
        if (isMissing(err)) return null;
        throw err;
      }
      const [row] = await db
        .select({ mime: blobs.mime })
        .from(blobs)
        .where(eq(blobs.backendKey, backendKey))
        .limit(1);
      if (!row) return null;
      return { size, mime: row.mime };
    },

    async delete(backendKey): Promise<void> {
      await client
        .send(
          new DeleteObjectCommand({
            Bucket: bucket,
            Key: keyPath(backendKey),
          }),
        )
        .catch((err: unknown) => {
          if (!isMissing(err)) throw err;
        });
    },
  };
}

function isMissing(err: unknown): boolean {
  // GetObject on a missing key throws NoSuchKey; HeadObject surfaces the same
  // 404 as NotFound (no XML body parsed) — match on both names and the
  // status code so backend quirks (rustfs vs AWS) cannot leak 404s upward.
  const e = err as {
    name?: string;
    $metadata?: { httpStatusCode?: number };
  };
  const name = e.name ?? "";
  return (
    name === NO_SUCH_KEY ||
    name === NO_SUCH_BUCKET ||
    name === NOT_FOUND ||
    e.$metadata?.httpStatusCode === 404
  );
}
