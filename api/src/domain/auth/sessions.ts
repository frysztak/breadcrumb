import { createHash, randomBytes } from "node:crypto";

import { and, eq, ne, sql } from "drizzle-orm";

import { config } from "../../config.js";
import { db } from "../../db/client.js";
import {
  sessions,
  users,
  type Session,
  type User,
} from "../../db/schema/index.js";

/**
 * Session lifecycle (T10 / raz.9). Opaque 32-byte random token, base64url for
 * the cookie; the DB stores only sha256(token) hex — a DB leak does not yield
 * usable cookies. TTL and sliding refresh come from config.SESSION_TTL_DAYS.
 */

const TTL_MS = config.SESSION_TTL_DAYS * 86_400_000;
// last_seen_at throttling: touch at most once per minute so the hot path
// (every authed request resolves the session) does not write per request.
const LAST_SEEN_THROTTLE_MS = 60_000;

export interface ResolvedSession {
  user: User;
  session: Session;
  /** True when this resolve extended expires_at (sliding refresh). The caller
   * re-issues the cookie so the browser TTL tracks the server row. */
  refreshed: boolean;
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/**
 * Creates a session row and returns the plaintext token exactly once — the
 * only place it ever exists; the cookie is set from it and it is never
 * stored or logged.
 */
export async function createSession(userId: string): Promise<{
  token: string;
  tokenHash: string;
}> {
  const token = randomBytes(32).toString("base64url");
  const tokenHash = sha256Hex(token);
  const now = new Date();
  await db.insert(sessions).values({
    tokenHash,
    userId,
    expiresAt: new Date(now.getTime() + TTL_MS),
    lastSeenAt: now,
  });
  return { token, tokenHash };
}

/**
 * Resolves a plaintext cookie token to its user + session, or null.
 * Rejects expired sessions (deleting the row immediately) and disabled users.
 * Side effects are throttled so this is safe on the per-request path:
 *  - last_seen_at updated at most once per 60s
 *  - sliding refresh: expires_at extended when LESS than half the TTL
 *    remains (remaining-lifetime, not createdAt — createdAt is immutable and
 *    would otherwise trigger a write on every request past half-life).
 *    Setting `refreshed` lets the HTTP layer re-issue the cookie so the
 *    browser TTL tracks the extended server row.
 */
export async function resolveSession(
  token: string,
): Promise<ResolvedSession | null> {
  const tokenHash = sha256Hex(token);
  const now = Date.now();
  const rows = await db
    .select({ user: users, session: sessions })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(eq(sessions.tokenHash, tokenHash))
    .limit(1);

  const row = rows[0];
  if (!row || row.user.disabledAt !== null) return null;

  const { user, session } = row;
  if (session.expiresAt.getTime() <= now) {
    // Dead on arrival: reject and clean up rather than leaving it for the
    // daily sweep (acceptance: expired session => me() null and row gone).
    await db.delete(sessions).where(eq(sessions.tokenHash, tokenHash));
    return null;
  }

  const refreshDue = session.expiresAt.getTime() - now < TTL_MS / 2;
  const touchDue = now - session.lastSeenAt.getTime() > LAST_SEEN_THROTTLE_MS;
  let refreshed = false;
  if (refreshDue || touchDue) {
    const [updated] = await db
      .update(sessions)
      .set({
        ...(refreshDue ? { expiresAt: new Date(now + TTL_MS) } : {}),
        ...(touchDue ? { lastSeenAt: new Date(now) } : {}),
      })
      .where(eq(sessions.tokenHash, tokenHash))
      .returning();
    if (updated) {
      session.expiresAt = updated.expiresAt;
      session.lastSeenAt = updated.lastSeenAt;
    }
    refreshed = refreshDue;
  }

  return { user, session, refreshed };
}

/** Revokes a session by its plaintext token (hashes before deleting). */
export async function revokeSession(token: string): Promise<void> {
  await db
    .delete(sessions)
    .where(eq(sessions.tokenHash, sha256Hex(token)));
}

/** Revokes a session by its stored SHA-256 hex (what ctx.session holds). */
export async function revokeSessionByHash(tokenHash: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.tokenHash, tokenHash));
}

/**
 * Revokes every session for a user except the one identified by
 * keepTokenHash (changePassword keeps the current session alive).
 */
export async function revokeAllForUser(
  userId: string,
  keepTokenHash?: string,
): Promise<void> {
  const where =
    keepTokenHash === undefined
      ? eq(sessions.userId, userId)
      : and(
          eq(sessions.userId, userId),
          ne(sessions.tokenHash, keepTokenHash),
        );
  await db.delete(sessions).where(where);
}

/**
 * Daily/at-boot sweep (raz.9 #6): plain SQL delete of expired sessions.
 * Runs from main.ts at boot and on a 24h interval. Returns deleted rows.
 */
export async function cleanupExpiredSessions(): Promise<number> {
  const result = await db.execute(
    sql`DELETE FROM sessions WHERE expires_at < now()`,
  );
  return result.rowCount ?? 0;
}
