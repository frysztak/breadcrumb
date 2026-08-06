import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { count, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { fileURLToPath } from "node:url";
import type { Pool } from "pg";

import * as schema from "../../src/db/schema/index.js";
import { UNIT_SEED, seedUnits } from "../../src/db/seed/units.js";

// NOTE: nothing here statically imports db/client.js or the tRPC router —
// client.ts snapshots DATABASE_URL when the module first loads, and the
// container URL is only known in beforeAll. Like foods.test.ts, the client
// (and anything depending on it, e.g. src/trpc/units.js) is imported
// dynamically AFTER process.env.DATABASE_URL is set.

/**
 * breadcrumb-raz.18 acceptance, DB side: `just db-seed` idempotency and the
 * units.list picker procedure. Starts a throwaway vchord-postgres container,
 * applies the real migration chain, seeds twice, and verifies:
 *
 *  - seed is idempotent: second run leaves the same row count
 *  - the full closed set lands (17 en + 15 pl = 32 rows)
 *  - units.list('pl') returns Polish rows with diacritic display names
 *  - units.list() defaults to PRIMARY_LANGUAGE
 */
let container: StartedPostgreSqlContainer;
let db: NodePgDatabase<typeof schema>;
let pool: Pool;

beforeAll(async () => {
  container = await new PostgreSqlContainer(
    "tensorchord/vchord-postgres:pg18-v1.1.1",
  ).start();

  process.env.DATABASE_URL = container.getConnectionUri();
  ({ db, pool } = await import("../../src/db/client.js"));

  await migrate(db, {
    migrationsFolder: fileURLToPath(
      new URL("../../src/db/migrations", import.meta.url),
    ),
  });
}, 180_000);

afterAll(async () => {
  await pool.end();
  await container.stop();
});

describe("seedUnits (just db-seed)", () => {
  it("upserts the full closed set", async () => {
    await seedUnits(db);

    const [{ total }] = await db.select({ total: count() }).from(schema.units);
    expect(total).toBe(UNIT_SEED.length);

    const [{ en }] = await db
      .select({ en: count() })
      .from(schema.units)
      .where(sql`language = 'en'`);
    const [{ pl }] = await db
      .select({ pl: count() })
      .from(schema.units)
      .where(sql`language = 'pl'`);
    expect(en).toBe(17);
    expect(pl).toBe(15);
  });

  it("is idempotent: second run leaves the same row count", async () => {
    await seedUnits(db);
    const [{ total }] = await db.select({ total: count() }).from(schema.units);
    expect(total).toBe(UNIT_SEED.length);
  });

  it("refreshes values on re-seed after an edit (upsert, not skip)", async () => {
    // Simulate drift: change a row directly, then re-seed and confirm the
    // seed value wins (onConflictDoUpdate, not DoNothing).
    await db.execute(
      sql`UPDATE units SET display_name = 'drifted' WHERE code = 'pl_lyzka'`,
    );
    await seedUnits(db);
    const [row] = await db
      .select()
      .from(schema.units)
      .where(sql`code = 'pl_lyzka'`);
    expect(row?.displayName).toBe("łyżka");
  });
});

describe("units.list (picker)", () => {
  it("returns Polish rows with diacritic display names", async () => {
    const { unitsRouter } = await import("../../src/trpc/units.js");
    const caller = unitsRouter.createCaller({} as never);
    const rows = await caller.list({ language: "pl" });

    const byCode = new Map(rows.map((r) => [r.code, r]));
    expect(byCode.get("pl_lyzeczka")?.displayName).toBe("łyżeczka");
    expect(byCode.get("pl_lyzka")?.displayName).toBe("łyżka");
    expect(byCode.get("pl_peczek")?.displayName).toBe("pęczek");
    expect(byCode.get("pl_zabek")?.displayName).toBe("ząbek");
    expect(rows.every((r) => r.language === "pl")).toBe(true);
  });

  it("defaults to PRIMARY_LANGUAGE when language is omitted", async () => {
    const { unitsRouter } = await import("../../src/trpc/units.js");
    const caller = unitsRouter.createCaller({} as never);
    const rows = await caller.list({});
    expect(rows.length).toBe(17);
    expect(rows.every((r) => r.language === "en")).toBe(true);
  });
});
