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
    // Acceptance bound — the whole create+called path, container already up.
    expect(elapsed).toBeLessThan(100);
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

  it("rolls back state between tests — the previous test's rows are gone", async () => {
    const { db } = await useTestDb();
    const users = await db.select().from(schema.users);
    const foods = await db.select().from(schema.foods);
    const recipes = await db.select().from(schema.recipes);
    expect(users).toEqual([]);
    expect(foods).toEqual([]);
    expect(recipes).toEqual([]);
  });
});
