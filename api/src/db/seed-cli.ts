import { count } from "drizzle-orm";

import { db, pool } from "./client.js";
import { UNIT_SEED, seedUnits } from "./seed/units.js";
import { units } from "./schema/foods.js";
import { logger } from "../logger.js";

// Standalone CLI (`just db-seed`): upsert the closed unit set and exit.
// Schema must exist first — run `just db-migrate` beforehand.
// Unlike the boot path, this process owns the pool, so close it here.
await seedUnits(db);
const rows = await db.select({ total: count() }).from(units);
const total = rows[0]?.total ?? 0;
logger.info(
  `units seed complete: ${UNIT_SEED.length} rows upserted (${total} in table)`,
);
await pool.end();
