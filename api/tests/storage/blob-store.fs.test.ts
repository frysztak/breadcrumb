import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";

import { useRollback, useTestDb, type Db } from "../harness/db.js";
import { describeBlobStore, sha256Hex } from "./blob-store.suite.js";
import { isUniqueViolation } from "../../src/storage/blob-store.js";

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
    const result = await store.put(Buffer.from("factory-default-check"), "text/plain");
    expect(result.deduped).toBe(false);
    expect(sha256Hex(Buffer.from("factory-default-check"))).toBe(result.sha256);
  });
});

describe("findOrCreateBlobRow error handling (raz.11 review)", () => {
  it("treats only a Postgres unique violation (23505) as a dedupe race", () => {
    const unique = new Error(
      'duplicate key value violates unique constraint "blobs_sha256_unique"',
    ) as Error & { code?: string };
    unique.code = "23505";
    expect(isUniqueViolation(unique)).toBe(true);

    const fkViolation = new Error("violates foreign key constraint") as Error & {
      code?: string;
    };
    fkViolation.code = "23503";
    expect(isUniqueViolation(fkViolation)).toBe(false);

    expect(isUniqueViolation(new Error("connection terminated"))).toBe(false);
    // A non-Error with a pg-style code is still a violation.
    expect(isUniqueViolation({ code: "23505" })).toBe(true);
    expect(isUniqueViolation(undefined)).toBe(false);
  });

  it("rethrows a non-unique insert failure even when a row for the hash exists", async () => {
    // The masking bug: a row appearing between the check-select and the
    // insert must NOT turn an unrelated insert failure into deduped:true.
    // A db fake is unavoidable here — the race is otherwise unreproducible.
    const { findOrCreateBlobRow } = await import("../../src/storage/blob-store.js");

    const fakeDb = {
      selectCount: 0,
      select() {
        const chain = {
          from: () => chain,
          where: () => chain,
          limit: () => chain,
          then: (resolve: (v: unknown) => void) => {
            // First select (pre-check) misses; the catch re-select finds a row.
            const rows =
              this.selectCount++ === 0
                ? []
                : [{ id: "11111111-1111-1111-1111-111111111111" }];
            resolve(rows);
          },
        };
        return chain;
      },
      insert() {
        const connectionError = new Error("connection terminated");
        const chain = {
          values: () => chain,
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
    expect(fakeDb.selectCount).toBe(1); // no re-select: error was not a race
  });
});
