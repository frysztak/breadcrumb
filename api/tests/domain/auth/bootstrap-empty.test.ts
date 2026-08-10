import { beforeAll, describe, expect, it } from "vitest";

import { useRollback, useTestDb, type Db } from "../../harness/db.js";

/**
 * breadcrumb-raz.10, the loud-warning branch: an empty DB with NO bootstrap
 * env vars must NOT create an admin (there is nothing to create it from) —
 * it logs the operator-facing warning and leaves the table empty. This file
 * boots its OWN worker WITHOUT the vars so the config snapshot has them
 * unset (bootstrap.test.ts covers the env-set branch in its own worker).
 */

useRollback();

let db: Db;
let ensureBootstrapAdmin: () => Promise<void>;

beforeAll(async () => {
  ({ db } = await useTestDb());
  const bootstrap = await import("../../../src/domain/auth/bootstrap.js");
  ensureBootstrapAdmin = bootstrap.ensureBootstrapAdmin;
}, 180_000);

describe("bootstrap with no env vars (raz.10)", () => {
  it("leaves the empty users table empty (the warning is the only effect)", async () => {
    const before = await db.execute("select count(*)::int as n from users");
    expect(before.rows[0].n).toBe(0);

    await ensureBootstrapAdmin();

    const after = await db.execute("select count(*)::int as n from users");
    expect(after.rows[0].n).toBe(0);
  });
});
