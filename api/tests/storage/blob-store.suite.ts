import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createReadStream } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Readable } from "node:stream";

import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import * as schema from "../../src/db/schema/index.js";
import type { BlobStore } from "../../src/storage/blob-store.js";
import type { Db } from "../harness/db.js";

/**
 * Behavioural suite shared by both backends (raz.11 acceptance #5: "the same
 * test suite" against fs and S3). Each backend test file boots its own store
 * (fs: temp dir, s3: rustfs container) and runs this suite verbatim.
 */
export interface BlobStoreSuiteSetup {
  store: BlobStore;
  db: Db;
  cleanup?: () => void | Promise<void>;
}

export function describeBlobStore(
  label: string,
  setup: () => Promise<BlobStoreSuiteSetup>,
): void {
  let store: BlobStore;
  let db: Db;
  let cleanup: BlobStoreSuiteSetup["cleanup"];

  beforeAll(async () => {
    const resolved = await setup();
    store = resolved.store;
    db = resolved.db;
    cleanup = resolved.cleanup;
  }, 180_000);
  afterAll(() => cleanup?.());

  describe(`BlobStore (${label})`, () => {
    it("put stores a buffer, records sha256/size/mime, and returns its backend key", async () => {
      const buf = randomBytes(2048);

      const result = await store.put(buf, "image/png");

      expect(result.deduped).toBe(false);
      expect(result.size).toBe(2048);
      expect(result.sha256).toBe(sha256Hex(buf));
      // Content-addressed key layout: <sha256[0:2]>/<sha256[2:4]>/<sha256>.
      expect(result.backendKey).toBe(
        `${result.sha256.slice(0, 2)}/${result.sha256.slice(2, 4)}/${result.sha256}`,
      );

      const [row] = await db
        .select()
        .from(schema.blobs)
        .where(eq(schema.blobs.id, result.id));
      expect(row).toMatchObject({
        sha256: result.sha256,
        size: 2048,
        mime: "image/png",
        backendKey: result.backendKey,
      });
    });

    it("put accepts a readable stream as well as a buffer", async () => {
      const buf = randomBytes(4096);
      const tmp = path.join(
        mkdtempSync(path.join(tmpdir(), "blob-src-")),
        "in.bin",
      );
      writeFileSync(tmp, buf);

      const result = await store.put(createReadStream(tmp), "video/mp4");
      rmSync(path.dirname(tmp), { recursive: true, force: true });

      expect(result.size).toBe(4096);
      expect(result.sha256).toBe(sha256Hex(buf));
    });

    it("putting the same bytes twice dedupes to one row", async () => {
      const buf = randomBytes(1024);

      const first = await store.put(buf, "image/jpeg");
      const second = await store.put(buf, "image/jpeg");

      expect(second.deduped).toBe(true);
      expect(second.id).toBe(first.id);
      expect(second.backendKey).toBe(first.backendKey);

      const rows = await db
        .select()
        .from(schema.blobs)
        .where(eq(schema.blobs.sha256, first.sha256));
      expect(rows).toHaveLength(1);
    });

    it("different bytes produce different rows and backend keys", async () => {
      const a = await store.put(randomBytes(512), "image/webp");
      const b = await store.put(randomBytes(512), "image/webp");

      expect(a.id).not.toBe(b.id);
      expect(a.backendKey).not.toBe(b.backendKey);
    });

    it("get returns the exact bytes stored", async () => {
      const buf = randomBytes(8192);
      const result = await store.put(buf, "image/png");

      const stream = await store.get(result.backendKey);
      expect(stream).not.toBeNull();
      const bytes = await collect(stream!);
      expect(bytes.equals(buf)).toBe(true);
      expect(sha256Hex(bytes)).toBe(result.sha256);
    });

    it("get honours a byte range", async () => {
      const buf = randomBytes(4096);
      const result = await store.put(buf, "image/png");

      const stream = await store.get(result.backendKey, {
        start: 100,
        end: 199,
      });
      const bytes = await collect(stream!);
      expect(bytes.equals(buf.subarray(100, 200))).toBe(true);
    });

    it("get returns null for a missing backend key", async () => {
      expect(
        await store.get(
          "ff/ff/ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
        ),
      ).toBeNull();
    });

    it("head reports size and mime for a stored blob", async () => {
      const buf = randomBytes(3000);
      const result = await store.put(buf, "image/heic");

      expect(await store.head(result.backendKey)).toEqual({
        size: 3000,
        mime: "image/heic",
      });
    });

    it("head returns null for a missing backend key", async () => {
      expect(
        await store.head(
          "aa/bb/aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899",
        ),
      ).toBeNull();
    });

    it("delete removes the object so get returns null", async () => {
      const result = await store.put(randomBytes(100), "image/png");

      await store.delete(result.backendKey);
      expect(await store.get(result.backendKey)).toBeNull();
    });

    it("delete of a missing key does not throw", async () => {
      await expect(
        store.delete(
          "00/11/00112233445566778899aabbccddeeff00112233445566778899aabbccdd",
        ),
      ).resolves.toBeUndefined();
    });
  });
}

export function sha256Hex(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

async function collect(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}
