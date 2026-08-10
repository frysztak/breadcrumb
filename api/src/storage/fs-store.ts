import { createReadStream } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";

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

/**
 * Filesystem backend (raz.11): blobs live under a root directory
 * (config.BLOB_FS_ROOT, default ./data/blobs) at the content-addressed
 * layout. Temp files are written inside <root>/.tmp so the final rename stays
 * on one filesystem (no EXDEV across /tmp vs data mounts).
 */
export function createFsStore(db: Db, root: string): BlobStore {
  const tempDir = path.join(root, ".tmp");

  return {
    async put(input, mime): Promise<PutResult> {
      const { tempPath, sha256, size } = await writeToTemp(input, tempDir);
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

      const finalPath = path.join(root, backendKey);
      await mkdir(path.dirname(finalPath), { recursive: true });
      await rename(tempPath, finalPath);
      return { id: row.id, sha256, size, backendKey, deduped: false };
    },

    async get(backendKey, range): Promise<Readable | null> {
      const finalPath = path.join(root, backendKey);
      try {
        await stat(finalPath);
      } catch {
        return null;
      }
      return createReadStream(
        finalPath,
        range ? { start: range.start, end: range.end } : undefined,
      );
    },

    async head(backendKey): Promise<BlobHead | null> {
      const finalPath = path.join(root, backendKey);
      let st;
      try {
        st = await stat(finalPath);
      } catch {
        return null;
      }
      const [row] = await db
        .select({ mime: blobs.mime })
        .from(blobs)
        .where(eq(blobs.backendKey, backendKey))
        .limit(1);
      if (!row) return null;
      return { size: st.size, mime: row.mime };
    },

    async delete(backendKey): Promise<void> {
      await rm(path.join(root, backendKey), { force: true });
    },
  };
}
