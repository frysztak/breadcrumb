import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";

import * as schema from "../../../src/db/schema/index.js";
import { useRollback, useTestDb, type Db } from "../../harness/db.js";

/**
 * breadcrumb-raz.10 acceptance: "Empty DB + BOOTSTRAP_ADMIN_* env vars =>
 * admin exists after first boot." This file boots its OWN worker with the
 * bootstrap vars set (each file gets its own container + config snapshot),
 * so the module-level config sees them.
 *
 * The harness's migrations create an EMPTY users table — exactly the
 * first-boot condition. ensureBootstrapAdmin() must create the admin; a
 * second call (users now exist) must be a no-op.
 */

useRollback();

const BOOTSTRAP_EMAIL = "bootstrap-admin@example.com";
const BOOTSTRAP_PASSWORD = "bootstrap-admin-password";

let db: Db;
let ensureBootstrapAdmin: () => Promise<void>;

beforeAll(async () => {
  ({ db } = await useTestDb({
    env: {
      BOOTSTRAP_ADMIN_EMAIL: BOOTSTRAP_EMAIL,
      BOOTSTRAP_ADMIN_PASSWORD: BOOTSTRAP_PASSWORD,
    },
  }));
  const bootstrap = await import("../../../src/domain/auth/bootstrap.js");
  ensureBootstrapAdmin = bootstrap.ensureBootstrapAdmin;
}, 180_000);

describe("first-run bootstrap admin (raz.10)", () => {
  it("creates an admin from the env vars when the users table is empty", async () => {
    // Fresh container: migrations applied, no users seeded.
    const before = await db.execute(
      "select count(*)::int as n from users",
    );
    expect(before.rows[0].n).toBe(0);

    await ensureBootstrapAdmin();

    const [admin] = await db
      .select()
      .from(schema.users)
      .where(eq(schema.users.email, BOOTSTRAP_EMAIL));
    expect(admin).toBeDefined();
    expect(admin!.role).toBe("admin");
    expect(admin!.disabledAt).toBeNull();

    // And the password actually works (raz.9 hasher).
    const { verifyPassword } = await import(
      "../../../src/domain/auth/passwords.js"
    );
    expect(await verifyPassword(admin!.passwordHash, BOOTSTRAP_PASSWORD)).toBe(
      true,
    );
  });

  it("is a no-op once users exist — the env vars are first-boot only", async () => {
    // Per-test rollback emptied the table; seed a non-admin user so the
    // table is no longer empty. Bootstrap must NOT mint the admin.
    await db.insert(schema.users).values({
      email: "someone@example.com",
      passwordHash: "h",
      displayName: "Someone",
      role: "user",
    });

    await ensureBootstrapAdmin();

    const rows = await db.execute(
      "select count(*)::int as n from users where email = 'bootstrap-admin@example.com'",
    );
    expect(rows.rows[0].n).toBe(0);
  });
});
