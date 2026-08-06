import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";

import * as schema from "../../src/db/schema/index.js";
import { useRollback, useTestDb } from "./db.js";

// breadcrumb-raz.27 acceptance proof:
//  - ONE container per worker, migrations + unit seed applied at boot
//  - a test can create a user and call a protected tRPC procedure in well
//    under 100ms once the container is up
//  - per-test BEGIN/ROLLBACK means no state leaks between tests or files
//
// The container is started lazily by the first useTestDb() call in this
// worker; the ~2-3s boot is NOT part of the measured window below.
//
// callAs/factories pull in config.ts via the appRouter, so they are imported
// dynamically AFTER the harness has set DATABASE_URL (module-level imports
// are hoisted and would snapshot the wrong env). schema/ is config-free and
// safe to import statically.

useRollback();

describe("test harness (raz.27)", () => {
  it("creates a user and calls a protected procedure in <100ms after container start", async () => {
    const { db } = await useTestDb();
    const { callAs } = await import("./caller.js");
    const { makeUser } = await import("./factories.js");

    const started = performance.now();
    const user = await makeUser(db, { email: "harness@example.com" });
    const me = await callAs(user, db).auth.me();
    const elapsed = performance.now() - started;

    expect(me?.email).toBe("harness@example.com");
    expect(me).not.toHaveProperty("passwordHash");
    // The point of the bound: this path is a handful of round-trips, NOT a
    // container boot or an argon2 hash. 1s is deliberately generous so a
    // loaded CI runner cannot flake it (the razor-thin <100ms from the issue
    // measures the same thing; assert the regression class, not the exact
    // millisecond — review finding).
    expect(elapsed).toBeLessThan(1_000);
  });

  it("makeUser/makeFood/makeRecipe insert with the seeded units present", async () => {
    const { db } = await useTestDb();
    const { makeFood, makeRecipe, makeUser } = await import("./factories.js");

    const user = await makeUser(db);
    const food = await makeFood(db);
    const recipe = await makeRecipe(db);
    expect(user.id).toBeTruthy();
    expect(food.canonicalKey).toBeTruthy();
    expect(recipe.title).toBe("Test Recipe");

    // Units were seeded at boot (closed set for PRIMARY_LANGUAGE=en).
    // NB: eq(), not the where({}) object shorthand — drizzle generates a
    // malformed `where $1` for this table (custom-type column), see raz.27.
    const rows = await db
      .select()
      .from(schema.units)
      .where(eq(schema.units.language, "en"));
    expect(rows.length).toBeGreaterThan(0);
  });

  it("db.transaction() stays inside the rollback boundary (savepoint emulation)", async () => {
    // drizzle's top-level transaction issues a raw BEGIN (ignored inside the
    // harness's outer transaction) whose COMMIT would silently commit the
    // whole test's state. The harness emulates it with SAVEPOINTs, so rows
    // written transactionally are still discarded by afterEach ROLLBACK —
    // proven by the next test finding an empty users table.
    const { db } = await useTestDb();
    await db.transaction(async (tx) => {
      await tx.insert(schema.users).values({
        email: "tx@example.com",
        passwordHash: "hash",
        displayName: "Tx",
      });
    });
    const rows = await db.select().from(schema.users);
    expect(rows).toHaveLength(1); // visible inside this test...
  });

  it("rolls back state between tests — the previous test's rows are gone", async () => {
    const { db } = await useTestDb();
    const users = await db.select().from(schema.users);
    const foods = await db.select().from(schema.foods);
    const recipes = await db.select().from(schema.recipes);
    expect(users).toEqual([]); // ...and gone in the next one
    expect(foods).toEqual([]);
    expect(recipes).toEqual([]);
  });
});
