import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";

import * as schema from "../../src/db/schema/index.js";
import { useRollback, useTestDb, type Db } from "../harness/db.js";

/**
 * breadcrumb-raz.10 acceptance, admin surface (trpc/routers/admin.ts).
 * Exercised through the in-process tRPC caller against the shared harness
 * container.
 *
 * Coverage:
 *  - a non-admin caller gets FORBIDDEN on every admin.* procedure
 *  - users.list: cursor pagination, q filter, exact projection
 *  - users.create: creates with the given role; CONFLICT on existing email
 *  - users.update: displayName/role/uiLanguage/unitPref
 *  - users.disable: sets disabled_at, revokes ALL sessions, self-disable is
 *    VALIDATION; users.enable clears it
 *  - users.resetPassword: rehashes + revokes all sessions
 */

useRollback();

type CallAs = (typeof import("../harness/caller.js"))["callAs"];

let db: Db;
let caller: ReturnType<CallAs>;
let adminCaller: ReturnType<CallAs>;
let admin: NonNullable<import("../../src/context.js").Context["user"]>;
let makeUser: (typeof import("../harness/factories.js"))["makeUser"];
let makeSession: (typeof import("../harness/factories.js"))["makeSession"];

const BASE = new Date("2026-01-01T00:00:00.000Z");

beforeAll(async () => {
  ({ db } = await useTestDb());
  const { callAs } = await import("../harness/caller.js");
  const factories = await import("../harness/factories.js");
  ({ makeUser, makeSession } = factories);

  admin = await makeUser(db, {
    email: "root-admin@example.com",
    role: "admin",
  });
  caller = callAs(await makeUser(db, { email: "plain-user@example.com" }), db);
  adminCaller = callAs(admin, db);
}, 180_000);

describe("authorisation", () => {
  it("a non-admin gets FORBIDDEN on every admin.* procedure", async () => {
    await expect(caller.admin.users.list({})).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(
      caller.admin.users.create({
        email: "x@example.com",
        displayName: "X",
        password: "a-very-long-password",
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller.admin.users.disable({ id: admin.id }),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(
      caller.admin.users.resetPassword({
        id: admin.id,
        newPassword: "a-very-long-password",
      }),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
});

describe("admin.users.list", () => {
  beforeEach(async () => {
    // Direct inserts: the cursor test needs distinct created_at values, and
    // the frozen-time harness would stamp every makeUser row identically.
    await db.insert(schema.users).values({
      email: "alice@example.com",
      displayName: "Alice",
      passwordHash: "h",
      createdAt: BASE,
    });
    await db.insert(schema.users).values({
      email: "alice-smith@example.com",
      displayName: "Alice Smith",
      passwordHash: "h",
      createdAt: new Date(BASE.getTime() + 60_000),
    });
    await db.insert(schema.users).values({
      email: "bob@example.com",
      displayName: "Bob",
      passwordHash: "h",
      createdAt: new Date(BASE.getTime() + 120_000),
      disabledAt: new Date(),
    });
  });

  it("returns cursor-paginated users newest first with the admin projection", async () => {
    const { items, nextCursor } = await adminCaller.admin.users.list({});
    // The beforeAll users (root-admin, plain-user) were created at real wall
    // time, newer than the fixed BASE fixtures — so assert on content and
    // ordering, not on a fixed first row.
    expect(items.length).toBeGreaterThanOrEqual(5);
    const bob = items.find((u) => u.email === "bob@example.com");
    expect(bob).toMatchObject({
      email: "bob@example.com",
      disabledAt: expect.any(Date),
      createdAt: new Date(BASE.getTime() + 120_000),
    });
    // No password_hash in the projection.
    for (const item of items) expect(item).not.toHaveProperty("passwordHash");
    // Newest first.
    const times = items.map((u) => u.createdAt.getTime());
    expect(times).toEqual([...times].sort((a, b) => b - a));
    expect(nextCursor).toBeNull();
  });

  it("paginates with a stable cursor", async () => {
    const page1 = await adminCaller.admin.users.list({ limit: 2 });
    expect(page1.items).toHaveLength(2);
    expect(page1.nextCursor).not.toBeNull();
    const page2 = await adminCaller.admin.users.list({
      cursor: page1.nextCursor!,
      limit: 2,
    });
    expect(page2.items).toHaveLength(2);
    // No overlap, no gap: the newest page-1 item is not in page 2.
    const page1Ids = new Set(page1.items.map((u) => u.id));
    expect(page2.items.every((u) => !page1Ids.has(u.id))).toBe(true);
  });

  it("filters by email/display-name substring, case-insensitively", async () => {
    const { items } = await adminCaller.admin.users.list({ q: "ALICE" });
    const emails = items.map((u) => u.email).sort();
    expect(emails).toEqual(["alice-smith@example.com", "alice@example.com"]);
  });
});

describe("admin.users.create", () => {
  it("creates a user with the given role and a usable login", async () => {
    const created = await adminCaller.admin.users.create({
      email: "  NEWBIE@Example.COM ",
      displayName: "Newbie",
      password: "a-very-long-password",
      role: "user",
    });
    expect(created).toMatchObject({
      email: "newbie@example.com", // normalized
      displayName: "Newbie",
      role: "user",
      disabledAt: null,
    });

    // The stored hash verifies against the password (raz.9 hasher).
    const { verifyPassword } =
      await import("../../src/domain/auth/passwords.js");
    const [row] = await db
      .select({ passwordHash: schema.users.passwordHash })
      .from(schema.users)
      .where(eq(schema.users.email, "newbie@example.com"));
    expect(
      await verifyPassword(row!.passwordHash!, "a-very-long-password"),
    ).toBe(true);
  });

  it("rejects an existing email with CONFLICT", async () => {
    await makeUser(db, { email: "taken@example.com" });
    await expect(
      adminCaller.admin.users.create({
        email: "taken@example.com",
        displayName: "Dup",
        password: "a-very-long-password",
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
});

describe("admin.users.update", () => {
  it("updates displayName, role, uiLanguage and unitPref", async () => {
    const target = await makeUser(db);
    const updated = await adminCaller.admin.users.update({
      id: target.id,
      displayName: "Renamed",
      role: "admin",
      uiLanguage: "pl",
      unitPref: "imperial",
    });
    expect(updated).toMatchObject({
      displayName: "Renamed",
      role: "admin",
      uiLanguage: "pl",
      unitPref: "imperial",
    });
  });

  it("is a no-op-safe partial update (only the given fields change)", async () => {
    const target = await makeUser(db, { uiLanguage: "pl" });
    const updated = await adminCaller.admin.users.update({
      id: target.id,
      displayName: "Only This",
    });
    expect(updated).toMatchObject({
      displayName: "Only This",
      uiLanguage: "pl",
    });
  });

  it("throws NOT_FOUND for an unknown user", async () => {
    await expect(
      adminCaller.admin.users.update({
        id: "00000000-0000-4000-8000-000000000000",
        displayName: "Ghost",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("admin.users.disable / enable", () => {
  it("disables the user, revokes ALL their sessions, and enable clears it", async () => {
    const target = await makeUser(db);
    const { tokenHash } = await makeSession(db, target.id);
    const [sessionBefore] = await db
      .select()
      .from(schema.sessions)
      .where(eq(schema.sessions.tokenHash, tokenHash));
    expect(sessionBefore).toBeDefined();

    const disabled = await adminCaller.admin.users.disable({ id: target.id });
    expect(disabled.disabledAt).not.toBeNull();

    // Every session is gone: the user is signed out everywhere immediately.
    const [sessionAfter] = await db
      .select()
      .from(schema.sessions)
      .where(eq(schema.sessions.tokenHash, tokenHash));
    expect(sessionAfter).toBeUndefined();

    const enabled = await adminCaller.admin.users.enable({ id: target.id });
    expect(enabled.disabledAt).toBeNull();
  });

  it("an admin cannot disable themselves (VALIDATION)", async () => {
    await expect(
      adminCaller.admin.users.disable({ id: admin.id }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("throws NOT_FOUND for an unknown user", async () => {
    await expect(
      adminCaller.admin.users.disable({
        id: "00000000-0000-4000-8000-000000000000",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("admin.users.resetPassword", () => {
  it("rehashes the password and revokes all sessions", async () => {
    const target = await makeUser(db);
    const oldHash = (
      await db
        .select({ passwordHash: schema.users.passwordHash })
        .from(schema.users)
        .where(eq(schema.users.id, target.id))
    )[0]!.passwordHash;
    const { tokenHash } = await makeSession(db, target.id);

    await adminCaller.admin.users.resetPassword({
      id: target.id,
      newPassword: "brand-new-password",
    });

    const [row] = await db
      .select({ passwordHash: schema.users.passwordHash })
      .from(schema.users)
      .where(eq(schema.users.id, target.id));
    expect(row!.passwordHash).not.toBe(oldHash);

    const { verifyPassword } =
      await import("../../src/domain/auth/passwords.js");
    expect(await verifyPassword(row!.passwordHash!, "brand-new-password")).toBe(
      true,
    );

    const [session] = await db
      .select()
      .from(schema.sessions)
      .where(eq(schema.sessions.tokenHash, tokenHash));
    expect(session).toBeUndefined();
  });
});
