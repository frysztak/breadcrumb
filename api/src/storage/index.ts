import { config } from "../config.js";
import { db, type Db } from "../db/client.js";
import { createFsStore } from "./fs-store.js";
import { createS3Store, type S3StoreOptions } from "./s3-store.js";
import type { BlobStore } from "./blob-store.js";

export type {
  BlobStore,
  PutResult,
  BlobRange,
  BlobHead,
} from "./blob-store.js";

/**
 * Blob store factory (raz.11 #4): reads config, returns the configured
 * backend. `options` overrides config for tests; s3 options are taken from
 * config (all S3_* validated as required when BLOB_BACKEND=s3).
 */
export interface BlobStoreOptions {
  backend?: "fs" | "s3";
  fsRoot?: string;
  s3?: S3StoreOptions;
}

export async function createBlobStore(
  dbHandle: Db = db,
  options: BlobStoreOptions = {},
): Promise<BlobStore> {
  const backend = options.backend ?? config.BLOB_BACKEND;
  if (backend === "fs") {
    return createFsStore(dbHandle, options.fsRoot ?? config.BLOB_FS_ROOT);
  }
  const s3: S3StoreOptions = options.s3 ?? {
    endpoint: config.S3_ENDPOINT!,
    bucket: config.S3_BUCKET!,
    region: config.S3_REGION!,
    accessKeyId: config.S3_ACCESS_KEY_ID!,
    secretAccessKey: config.S3_SECRET_ACCESS_KEY!,
  };
  return createS3Store(dbHandle, s3);
}

/**
 * Exported singleton used by the HTTP routes (main.ts). Tests construct
 * stores explicitly with createBlobStore instead — the singleton's config
 * snapshot is fixed at module load.
 */
export const blobStore: Promise<BlobStore> = createBlobStore();
