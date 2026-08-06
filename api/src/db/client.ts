import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";

import { config } from "../config.js";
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

export const db = drizzle(pool, { schema });

export type Db = typeof db;

/**
 * The transaction type yielded by `db.transaction(...)`. Defined once here so
 * jobs/ and trpc/ can type their `tx` parameters without importing `db` (and
 * pulling the config parse into client bundles).
 */
export type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];
