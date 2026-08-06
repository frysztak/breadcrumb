import { db } from "../db/client.js";
import { runMigrations } from "../db/migrate.js";
import { enqueue } from "./index.js";
import "./tasks/index.js"; // register tasks so enqueue finds the schema
import { logger } from "../logger.js";

// Smoke-test CLI (breadcrumb-raz.12): enqueue one noop job so a running
// `just dev-worker` picks it up and logs it.
//
//   just enqueue-noop

await runMigrations();

await db.transaction(async (tx) => {
  await enqueue(tx, "noop", { hello: "from enqueue-noop" });
});
logger.info("enqueued noop job");

await db.$client.end();
