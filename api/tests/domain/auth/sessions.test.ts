import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { fileURLToPath } from "node:url";
import type { Pool } from "pg";

import * as schema from "../../../src/db/schema/index.js";

/**
 * Session lifecycle unit tests (raz.9 #2): opaque token vs stored hash,
 * expiry rejection + cleanup, disabled users, sliding refresh, last_seen
 * throttle, revocation, and the daily SQL sweep.
 */

const TTL_MS = 30 * 86_400_000; // matches SESSION_TTL_DAYS=30 set below

let container: StartedPostgreSqlContainer;
let db: NodePgDatabase;
let pool: Pool;
let sessions: typeof import("../../../src/domain/auth/sessions.js");

beforeAll(async () => {
  container = await new PostgreSqlContainer(
    "tensorchord/vchord-postgres:pg18-v1.1.1",
  ).start();

  process.env.DATABASE_URL = container.getConnectionUri();
  process.env.SESSION_TTL_DAYS = "30";
  process.env.SESSION_COOKIE_NAME = "test_session";

  ({ db, pool } = await import("../../../src/db/client.js"));
  sessions = await import("../../../src/domain/auth/sessions.js");

  await migrate(db, {
    migrationsFolder: fileURLToPath(
      new URL("../../../src/db/migrations", import.meta.url),
    ),
  });
}, 180_000);

afterAll(async () => {
  await pool.end();
  await container.stop();
}, 60_000);

async function insertUser(email: string, disabled = false) {
  const [user] = await db
    .insert(schema.users)
    .values({
      email,
      passwordHash: "unused-in-session-tests",
      displayName: email.split("@")[0],
      disabledAt: disabled ? new Date() : null,
    })
    .returning({ id: schema.users.id });
  return user.id;
}

async function insertSession(
  userId: string,
  token: string,
  overrides: Partial<typeof schema.sessions.$inferInsert> = {},
) {
  const now = Date.now();
  return db.insert(schema.sessions).values({
    tokenHash: sessions.sha256Hex(token),
    userId,
    expiresAt: new Date(now + TTL_MS),
    lastSeenAt: new Date(now),
    createdAt: new Date(now),
    ...overrides,
  });
}

describe("sessions (raz.9)", () => {
  it("stores only the sha256 hex of the opaque token, never the token", async () => {
    const userId = await insertUser("opaque@example.com");
    const { token, tokenHash } = await sessions.createSession(userId);

    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/); // 32 bytes base64url
    expect(tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(tokenHash).not.toBe(token);

    const [row] = await db
      .select()
      .from(schema.sessions)
      .where(eq(schema.sessions.tokenHash, tokenHash));
    expect(row.tokenHash).toBe(tokenHash);
    // The plaintext token must not appear anywhere in the row.
    expect(JSON.stringify(row)).not.toContain(token);
  });

  it("resolves a valid token to user + session", async () => {
    const userId = await insertUser("valid@example.com");
    const { token } = await sessions.createSession(userId);
    const resolved = await sessions.resolveSession(token);
    expect(resolved).not.toBeNull();
    expect(resolved!.user.id).toBe(userId);
    expect(resolved!.session.userId).toBe(userId);
  });

  it("returns null for an unknown token", async () => {
    await expect(sessions.resolveSession("no-such-token")).resolves.toBeNull();
  });

  it("rejects an expired session and deletes the row immediately", async () => {
    const userId = await insertUser("expired@example.com");
    const token = "expired-token-1";
    await insertSession(userId, token, {
      expiresAt: new Date(Date.now() - 60_000),
    });

    await expect(sessions.resolveSession(token)).resolves.toBeNull();
    const rows = await db
      .select()
      .from(schema.sessions)
      .where(eq(schema.sessions.tokenHash, sessions.sha256Hex(token)));
    expect(rows).toEqual([]);
  });

  it("rejects a disabled user's session but keeps the row for the sweep", async () => {
    const userId = await insertUser("disabled@example.com", true);
    const { token, tokenHash } = await sessions.createSession(userId);

    await expect(sessions.resolveSession(token)).resolves.toBeNull();
    const rows = await db
      .select()
      .from(schema.sessions)
      .where(eq(schema.sessions.tokenHash, tokenHash));
    expect(rows).toHaveLength(1); // not deleted — expires naturally
  });

  it("sliding refresh: extends expires_at when >half the TTL has elapsed", async () => {
    const userId = await insertUser("refresh@example.com");
    const token = "refresh-token-1";
    const tokenHash = sessions.sha256Hex(token);
    const createdAt = new Date(Date.now() - TTL_MS * 0.6);
    await insertSession(userId, token, {
      createdAt,
      expiresAt: new Date(createdAt.getTime() + TTL_MS), // 40% left
      lastSeenAt: createdAt,
    });

    const before = Date.now();
    const resolved = await sessions.resolveSession(token);
    const after = Date.now();
    expect(resolved!.refreshed).toBe(true);

    const [row] = await db
      .select()
      .from(schema.sessions)
      .where(eq(schema.sessions.tokenHash, tokenHash));
    const extended = row.expiresAt.getTime();
    // Extended to (now + full TTL), within request-time slack.
    expect(extended).toBeGreaterThanOrEqual(before + TTL_MS - 60_000);
    expect(extended).toBeLessThanOrEqual(after + TTL_MS + 60_000);
  });

  it("does not extend expires_at when less than half the TTL elapsed", async () => {
    const userId = await insertUser("norefresh@example.com");
    const token = "norefresh-token-1";
    const tokenHash = sessions.sha256Hex(token);
    const createdAt = new Date(Date.now() - TTL_MS * 0.2);
    const expiresAt = new Date(createdAt.getTime() + TTL_MS);
    await insertSession(userId, token, { createdAt, expiresAt });

    const resolved = await sessions.resolveSession(token);
    expect(resolved!.refreshed).toBe(false);
    const [row] = await db
      .select()
      .from(schema.sessions)
      .where(eq(schema.sessions.tokenHash, tokenHash));
    expect(row.expiresAt.getTime()).toBe(expiresAt.getTime());
  });

  it("updates last_seen_at at most once per 60s", async () => {
    const userId = await insertUser("touch@example.com");

    // Stale lastSeenAt (2 min ago) -> touched on resolve; no expiry refresh.
    const staleToken = "stale-token-1";
    const staleHash = sessions.sha256Hex(staleToken);
    await insertSession(userId, staleToken, {
      lastSeenAt: new Date(Date.now() - 120_000),
    });
    const staleResolved = await sessions.resolveSession(staleToken);
    expect(staleResolved!.refreshed).toBe(false);
    const [staleRow] = await db
      .select()
      .from(schema.sessions)
      .where(eq(schema.sessions.tokenHash, staleHash));
    expect(Date.now() - staleRow.lastSeenAt.getTime()).toBeLessThan(5_000);

    // Fresh lastSeenAt (5s ago) -> left untouched.
    const freshToken = "fresh-token-1";
    const freshHash = sessions.sha256Hex(freshToken);
    const freshLastSeen = new Date(Date.now() - 5_000);
    await insertSession(userId, freshToken, { lastSeenAt: freshLastSeen });
    await sessions.resolveSession(freshToken);
    const [freshRow] = await db
      .select()
      .from(schema.sessions)
      .where(eq(schema.sessions.tokenHash, freshHash));
    expect(freshRow.lastSeenAt.getTime()).toBe(freshLastSeen.getTime());
  });

  it("revokeSession removes the row by plaintext token", async () => {
    const userId = await insertUser("revoke@example.com");
    const { token, tokenHash } = await sessions.createSession(userId);

    await sessions.revokeSession(token);
    const rows = await db
      .select()
      .from(schema.sessions)
      .where(eq(schema.sessions.tokenHash, tokenHash));
    expect(rows).toEqual([]);
  });

  it("revokeAllForUser revokes everything except the kept session", async () => {
    const userId = await insertUser("revokeall@example.com");
    const { tokenHash: keepHash } = await sessions.createSession(userId);
    const { tokenHash: other1 } = await sessions.createSession(userId);
    const { tokenHash: other2 } = await sessions.createSession(userId);

    await sessions.revokeAllForUser(userId, keepHash);
    const remaining = await db
      .select({ tokenHash: schema.sessions.tokenHash })
      .from(schema.sessions)
      .where(eq(schema.sessions.userId, userId));
    expect(remaining.map((r) => r.tokenHash)).toEqual([keepHash]);
    expect(remaining).not.toContain(other1);
    expect(remaining).not.toContain(other2);
  });

  it("cleanupExpiredSessions deletes only expired rows (plain SQL sweep)", async () => {
    const userId = await insertUser("sweep@example.com");
    const expiredToken = "expired-sweep-token";
    await insertSession(userId, expiredToken, {
      expiresAt: new Date(Date.now() - 1_000),
    });
    const validToken = "valid-sweep-token";
    await insertSession(userId, validToken);

    const deleted = await sessions.cleanupExpiredSessions();
    expect(deleted).toBeGreaterThanOrEqual(1);

    const left = await db
      .select({ tokenHash: schema.sessions.tokenHash })
      .from(schema.sessions)
      .where(
        sql`${schema.sessions.tokenHash} IN (${sessions.sha256Hex(expiredToken)}, ${sessions.sha256Hex(validToken)})`,
      );
    expect(left.map((r) => r.tokenHash)).toEqual([sessions.sha256Hex(validToken)]);
  });
});
