import { fileURLToPath } from "node:url";

import { PostgreSqlContainer } from "@testcontainers/postgresql";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { count, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import * as schema from "../../src/db/schema/index.js";
import { UNIT_SEED, seedUnits } from "../../src/db/seed/units.js";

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

describe("unit seed contract", () => {
  it("upserts the full multilingual set and powers language-filtered pickers", async () => {
    await seedUnits(db);
    await db.execute(
      sql`update units set display_name = 'drifted' where code = 'pl_lyzka'`,
    );
    await seedUnits(db);

    const [{ total }] = await db.select({ total: count() }).from(schema.units);
    expect(total).toBe(UNIT_SEED.length);
    const { unitsRouter } = await import("../../src/trpc/units.js");
    const caller = unitsRouter.createCaller({} as never);
    const polish = await caller.list({ language: "pl" });
    expect(polish).toHaveLength(15);
    expect(
      new Map(polish.map((unit) => [unit.code, unit])).get("pl_lyzka")
        ?.displayName,
    ).toBe("łyżka");
    expect(polish.every((unit) => unit.language === "pl")).toBe(true);

    const primary = await caller.list({});
    expect(primary).toHaveLength(17);
    expect(primary.every((unit) => unit.language === "en")).toBe(true);
  });
});
