import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import * as schema from "../../src/db/schema/index.js";
import { useRollback, useTestDb, type Db } from "../harness/db.js";
import { describeBlobStore, sha256Hex } from "./blob-store.suite.js";

/**
 * Local-filesystem backend (raz.11). Acceptance #2: "Files land at
 * data/blobs/ab/cd/abcd... under the fs backend" — the fs-specific layout
 * test lives here; everything else runs the shared suite.
 */

useRollback();

let db: Db;
let root: string;

const setup = async () => {
  ({ db } = await useTestDb());
  root = mkdtempSync(path.join(tmpdir(), "breadcrumb-blobs-"));
  const { createBlobStore } = await import("../../src/storage/index.js");
  const store = await createBlobStore(db, { backend: "fs", fsRoot: root });
  return {
    store,
    db,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
};

describeBlobStore("fs", setup);

describe("fs backend layout (raz.11)", () => {
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("files land at <root>/<ab>/<cd>/<sha256>", async () => {
    const { createBlobStore } = await import("../../src/storage/index.js");
    const store = await createBlobStore(db, { backend: "fs", fsRoot: root });
    const buf = Buffer.from("layout-check-bytes");
    const result = await store.put(buf, "image/png");

    const expected = path.join(root, result.backendKey);
    expect(existsSync(expected)).toBe(true);
    expect(result.backendKey).toBe(
      `${result.sha256.slice(0, 2)}/${result.sha256.slice(2, 4)}/${result.sha256}`,
    );
  });

  it("factory defaults to the fs backend when no backend option is given", async () => {
    const { createBlobStore } = await import("../../src/storage/index.js");
    const store = await createBlobStore(db, { fsRoot: root });
    const result = await store.put(
      Buffer.from("factory-default-check"),
      "text/plain",
    );
    expect(result.deduped).toBe(false);
    expect(sha256Hex(Buffer.from("factory-default-check"))).toBe(result.sha256);
  });
});

describe("blob row transaction (raz.15 review)", () => {
  it("rethrows a non-unique insert failure", async () => {
    // A db fake is unavoidable here — a driver failure after the pre-check is
    // otherwise unreproducible. It must never become a dedupe success.
    const { findOrCreateBlobRow } =
      await import("../../src/storage/blob-store.js");

    const fakeDb = {
      select() {
        const chain = {
          from: () => chain,
          where: () => chain,
          limit: () => chain,
          then: (resolve: (v: unknown) => void) => resolve([]),
        };
        return chain;
      },
      insert() {
        const connectionError = new Error("connection terminated");
        const chain = {
          values: () => chain,
          onConflictDoUpdate: () => chain,
          returning: () => chain,
          then: (_resolve: unknown, reject: (e: Error) => void) => {
            reject(connectionError);
          },
        };
        return chain;
      },
    } as unknown as Db;

    await expect(
      findOrCreateBlobRow(fakeDb, {
        sha256: "f".repeat(64),
        size: 1,
        mime: "image/png",
        backendKey: "ff/ff/" + "f".repeat(64),
      }),
    ).rejects.toThrow("connection terminated");
  });

  it("rolls back the blob row when its transactional callback fails", async () => {
    const { createBlobStore } = await import("../../src/storage/index.js");
    const store = await createBlobStore(db, { backend: "fs", fsRoot: root });
    const bytes = Buffer.from("callback-rollback-check");

    await expect(
      store.put(bytes, "image/jpeg", {
        afterRow: async () => {
          throw new Error("thumbnail enqueue failed");
        },
      }),
    ).rejects.toThrow("thumbnail enqueue failed");

    expect(
      await db
        .select({ id: schema.blobs.id })
        .from(schema.blobs)
        .where(eq(schema.blobs.sha256, sha256Hex(bytes))),
    ).toEqual([]);
  });
});
