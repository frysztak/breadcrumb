import { useRollback, useTestDb, type Db } from "../harness/db.js";
import { startRustFs } from "../helpers/rustfs.js";
import { describeBlobStore } from "./blob-store.suite.js";

/**
 * S3 backend against a real RustFS container (raz.11 acceptance #5: the same
 * store suite passes with the object-store backend). The store is constructed
 * with explicit options, so this file never touches BLOB_BACKEND env — no
 * boot-order coupling with the fs suite if they share a vitest worker.
 */

useRollback();

let db: Db;

const setup = async () => {
  const rustfs = await startRustFs();
  ({ db } = await useTestDb());
  const { createS3Store } = await import("../../src/storage/s3-store.js");
  const store = await createS3Store(db, {
    endpoint: rustfs.endpoint,
    bucket: rustfs.bucket,
    region: "us-east-1",
    accessKeyId: rustfs.accessKeyId,
    secretAccessKey: rustfs.secretAccessKey,
  });
  return {
    store,
    db,
    cleanup: async () => {
      await rustfs.container.stop();
    },
  };
};

describeBlobStore("s3 (rustfs)", setup);
