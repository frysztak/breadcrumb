import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { fileURLToPath } from "node:url";
import type { Pool } from "pg";

import * as schema from "../../src/db/schema/index.js";

/**
 * breadcrumb-raz.4 acceptance: users/sessions/api_tokens land with migration
 * 0002. Starts a throwaway vchord-postgres container, applies the real
 * migration chain, and verifies:
 *
 *  - the three tables exist with the exact columns/types/defaults from the
 *    T4 sketch (plus the three auth enums and the two sessions indexes)
 *  - email uniqueness is case-insensitive (citext): a second user whose email
 *    differs only in case is rejected
 *  - deleting a user cascades sessions and api_tokens
 *  - role/unit_pref/ui_language defaults apply on insert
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
}, 60_000);

describe("auth schema (breadcrumb-raz.4)", () => {
  it("creates users/sessions/api_tokens with the T4 columns, enums and indexes", async () => {
    const tables = await db.execute(sql`
      SELECT tablename FROM pg_tables
      WHERE schemaname = 'public'
        AND tablename IN ('users', 'sessions', 'api_tokens')
      ORDER BY tablename
    `);
    expect(tables.rows.map((r) => r.tablename)).toEqual([
      "api_tokens",
      "sessions",
      "users",
    ]);

    const columns = await db.execute(sql`
      SELECT table_name, column_name, data_type, udt_name, is_nullable,
             column_default
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name IN ('users', 'sessions', 'api_tokens')
      ORDER BY table_name, ordinal_position
    `);

    const byTable = new Map<string, Record<string, unknown>[]>();
    for (const row of columns.rows) {
      const list = byTable.get(row.table_name as string) ?? [];
      list.push(row);
      byTable.set(row.table_name as string, list);
    }

    const users = byTable.get("users")!;
    expect(users.map((c) => c.column_name as string)).toEqual([
      "id",
      "email",
      "password_hash",
      "display_name",
      "ui_language",
      "unit_pref",
      "role",
      "disabled_at",
      "created_at",
    ]);
    expect(users.find((c) => c.column_name === "email")).toMatchObject({
      udt_name: "citext",
      is_nullable: "NO",
    });
    expect(users.find((c) => c.column_name === "unit_pref")).toMatchObject({
      udt_name: "unit_pref",
      column_default: "'metric'::unit_pref",
    });
    expect(users.find((c) => c.column_name === "role")).toMatchObject({
      udt_name: "user_role",
      column_default: "'user'::user_role",
    });
    expect(users.find((c) => c.column_name === "ui_language")).toMatchObject({
      column_default: "'en'::text",
    });
    expect(users.find((c) => c.column_name === "created_at")).toMatchObject({
      is_nullable: "NO",
    });
    expect(users.find((c) => c.column_name === "disabled_at")).toMatchObject({
      is_nullable: "YES",
    });

    const sessions = byTable.get("sessions")!;
    expect(sessions.map((c) => c.column_name as string)).toEqual([
      "token_hash",
      "user_id",
      "created_at",
      "expires_at",
      "last_seen_at",
    ]);
    expect(sessions.find((c) => c.column_name === "expires_at")).toMatchObject({
      is_nullable: "NO",
    });

    const apiTokens = byTable.get("api_tokens")!;
    expect(apiTokens.map((c) => c.column_name as string)).toEqual([
      "id",
      "user_id",
      "token_hash",
      "name",
      "scope",
      "created_at",
      "last_used_at",
    ]);
    expect(apiTokens.find((c) => c.column_name === "scope")).toMatchObject({
      udt_name: "api_token_scope",
    });

    const enums = await db.execute(sql`
      SELECT t.typname, e.enumlabel
      FROM pg_type t
      JOIN pg_enum e ON e.enumtypid = t.oid
      WHERE t.typname IN ('api_token_scope', 'unit_pref', 'user_role')
      ORDER BY t.typname, e.enumsortorder
    `);
    expect(enums.rows).toEqual([
      { typname: "api_token_scope", enumlabel: "capture" },
      { typname: "unit_pref", enumlabel: "metric" },
      { typname: "unit_pref", enumlabel: "imperial" },
      { typname: "user_role", enumlabel: "admin" },
      { typname: "user_role", enumlabel: "user" },
    ]);

    const indexes = await db.execute(sql`
      SELECT indexname FROM pg_indexes
      WHERE schemaname = 'public'
        AND indexname IN ('sessions_user_id_idx', 'sessions_expires_at_idx')
      ORDER BY indexname
    `);
    expect(indexes.rows.map((r) => r.indexname)).toEqual([
      "sessions_expires_at_idx",
      "sessions_user_id_idx",
    ]);
  });

  it("rejects a second user whose email differs only in case (citext unique)", async () => {
    await db.insert(schema.users).values({
      email: "Ada@example.com",
      passwordHash: "hash-a",
      displayName: "Ada",
    });

    await expect(
      Promise.resolve(
        db.insert(schema.users).values({
          email: "ada@example.com",
          passwordHash: "hash-b",
          displayName: "Ada duplicate",
        }),
      ),
    ).rejects.toMatchObject({
      cause: { message: expect.stringMatching(/duplicate key/) },
    });
  });

  it("applies role/unit_pref/ui_language defaults on insert", async () => {
    const [row] = await db
      .insert(schema.users)
      .values({
        email: "new@example.com",
        passwordHash: "hash",
        displayName: "New",
      })
      .returning({
        role: schema.users.role,
        unitPref: schema.users.unitPref,
        uiLanguage: schema.users.uiLanguage,
      });
    expect(row).toEqual({
      role: "user",
      unitPref: "metric",
      uiLanguage: "en",
    });
  });

  it("cascades sessions and api_tokens when a user is deleted", async () => {
    const [user] = await db
      .insert(schema.users)
      .values({
        email: "grace@example.com",
        passwordHash: "hash",
        displayName: "Grace",
      })
      .returning({ id: schema.users.id });

    await db.insert(schema.sessions).values({
      tokenHash: "a".repeat(64),
      userId: user.id,
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    await db.insert(schema.apiTokens).values({
      userId: user.id,
      tokenHash: "b".repeat(64),
      name: "capture token",
      scope: "capture",
    });

    await db.delete(schema.users).where(eq(schema.users.id, user.id));

    const orphans = await Promise.all([
      db
        .select()
        .from(schema.sessions)
        .where(eq(schema.sessions.userId, user.id)),
      db
        .select()
        .from(schema.apiTokens)
        .where(eq(schema.apiTokens.userId, user.id)),
    ]);
    expect(orphans).toEqual([[], []]);
  });
});
