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
