import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import * as schema from "../../src/db/schema/index.js";
import { useRollback, useTestDb, type Db } from "../harness/db.js";
import {
  installGraphileWorkerSchema,
  registerImportTasks,
} from "../harness/queue.js";

useRollback();

let db: Db;

beforeAll(async () => {
  ({ db } = await useTestDb());
  await installGraphileWorkerSchema();
  await registerImportTasks();
}, 180_000);

async function insertBlob(index: number, mime = "image/png") {
  const sha256 = index.toString(16).padStart(64, "0");
  const [blob] = await db
    .insert(schema.blobs)
    .values({
      sha256,
      size: 1,
      mime,
      backendKey: `${sha256.slice(0, 2)}/${sha256.slice(2, 4)}/${sha256}`,
    })
    .returning();
  return blob!;
}

describe("thumbnail backfill", () => {
  it("commits bounded batches and skips completed thumbnail derivatives", async () => {
    const source = await insertBlob(1);
    const derivative = await insertBlob(2, "image/webp");
    await db
      .update(schema.blobs)
      .set({ thumbKey: derivative.backendKey })
      .where(sql`${schema.blobs.id} = ${source.id}`);
    await db.insert(schema.blobDerivatives).values({
      sourceBlobId: source.id,
      purpose: "thumbnail",
      blobId: derivative.id,
    });
    const first = await insertBlob(3);
    const second = await insertBlob(4);
    const third = await insertBlob(5);

    const { enqueueThumbnailBackfill } =
      await import("../../src/jobs/thumbnail-backfill.js");
    expect(await enqueueThumbnailBackfill(db, { batchSize: 2 })).toBe(3);

    const rows = await db.execute(
      sql`select j.payload->>'blobId' as "blobId"
          from graphile_worker._private_jobs j
          join graphile_worker._private_tasks t on t.id = j.task_id
          where t.identifier = 'thumbnail'
          order by j.payload->>'blobId'`,
    );
    expect(rows.rows).toEqual(
      [first.id, second.id, third.id].sort().map((blobId) => ({ blobId })),
    );
  });
});
