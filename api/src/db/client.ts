import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";

import { config } from "../config.js";
import { logger } from "../logger.js";
import * as schema from "./schema/index.js";

/**
 * One shared pool for the process (api or worker). Size comes from
 * DATABASE_POOL_MAX (default 10). Closing the pool is the process's job —
 * migrate.ts and any graceful-shutdown path end it explicitly.
 */
export const pool = new Pool({
  connectionString: config.DATABASE_URL,
  max: config.DATABASE_POOL_MAX,
});

// Idle-client error handlers (graphile-worker PEH). pg surfaces connection
// losses on idle clients as 'error' events; with no listener Node would
// crash the process, and graphile-worker would install a silent no-op in
// our place when handed this pool. Log through pino so the same sink and
// LOG_LEVEL filter cover postgres errors too.
pool.on("error", (err) => {
  logger.error({ err }, "postgres pool idle client error");
});
pool.on("connect", (client) => {
  client.on("error", (err) => {
    logger.error({ err }, "postgres client error (checked out, idle)");
  });
});

export const db = drizzle(pool, { schema });

export type Db = typeof db;

/**
 * The transaction type yielded by `db.transaction(...)`. Defined once here so
 * jobs/ and trpc/ can type their `tx` parameters without importing `db` (and
 * pulling the config parse into client bundles).
 */
export type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];
