import { describe, expect, it } from "vitest";

import * as schema from "../../src/db/schema/index.js";
import { useRollback, useTestDb } from "./db.js";

useRollback();

describe("database harness isolation", () => {
  it("keeps nested transactions inside the rollback boundary", async () => {
    const { db } = await useTestDb();
    await db.transaction(async (tx) => {
      await tx.insert(schema.users).values({
        email: "tx@example.com",
        passwordHash: "hash",
        displayName: "Tx",
      });
    });
    expect(await db.select().from(schema.users)).toHaveLength(1);
  });

  it("rolls back the previous test's nested transaction", async () => {
    const { db } = await useTestDb();
    expect(await db.select().from(schema.users)).toEqual([]);
  });
});
