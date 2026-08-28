import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";

import * as schema from "../../../src/db/schema/index.js";
import { useRollback, useTestDb, type Db } from "../../harness/db.js";

useRollback();

const EMAIL = "bootstrap-admin@example.com";
const PASSWORD = "bootstrap-admin-password";
let db: Db;
let ensureBootstrapAdmin: () => Promise<void>;

beforeAll(async () => {
  ({ db } = await useTestDb({
    env: {
      BOOTSTRAP_ADMIN_EMAIL: EMAIL,
      BOOTSTRAP_ADMIN_PASSWORD: PASSWORD,
    },
  }));
  ({ ensureBootstrapAdmin } =
    await import("../../../src/domain/auth/bootstrap.js"));
}, 180_000);

describe("first-run bootstrap admin", () => {
  it("creates credentials only while the users table is empty", async () => {
    await ensureBootstrapAdmin();
    const [admin] = await db
      .select()
      .from(schema.users)
      .where(eq(schema.users.email, EMAIL));
    expect(admin).toMatchObject({ role: "admin", disabledAt: null });
    const { verifyPassword } =
      await import("../../../src/domain/auth/passwords.js");
    expect(admin.passwordHash).not.toBeNull();
    expect(await verifyPassword(admin.passwordHash!, PASSWORD)).toBe(true);

    await db.delete(schema.users).where(eq(schema.users.id, admin.id));
    await db.insert(schema.users).values({
      email: "existing@example.com",
      passwordHash: "hash",
      displayName: "Existing",
    });
    await ensureBootstrapAdmin();
    expect(
      await db.select().from(schema.users).where(eq(schema.users.email, EMAIL)),
    ).toEqual([]);
  });
});
