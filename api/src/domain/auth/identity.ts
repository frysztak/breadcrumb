import { createHash } from "node:crypto";

import { eq } from "drizzle-orm";
import type { FastifyRequest, FastifyReply } from "fastify";
import "@fastify/cookie";

import { config } from "../../config.js";
import { db } from "../../db/client.js";
import {
  apiTokens,
  users,
  type Session,
  type User,
} from "../../db/schema/index.js";
import { resolveSession } from "./sessions.js";
import { setSessionCookie } from "./cookies.js";

// last_used_at throttling for API-token auth (raz.10): touch at most once
// per minute so the hot path (every authed request) does not write per
// request — same discipline as sessions' last_seen_at.
const LAST_USED_THROTTLE_MS = 60_000;

export interface ResolvedIdentity {
  user: User | null;
  session: Session | null;
}

/**
 * Resolves identity from the session cookie first, then the
 * Authorization: Bearer <api-token> header (extension path, T10). Both store
 * only the SHA-256 hex of the opaque token (T11 Auth), never the token.
 *
 * Shared by the tRPC context (context.ts) and the plain-Fastify blob routes
 * (http/blobs.ts, raz.11) so one code path authorises every surface.
 */
export async function resolveIdentity(
  req: FastifyRequest,
  res: FastifyReply,
): Promise<ResolvedIdentity> {
  const cookieToken = req.cookies?.[config.SESSION_COOKIE_NAME];
  if (typeof cookieToken === "string" && cookieToken !== "") {
    const fromSession = await lookupSession(cookieToken, res);
    if (fromSession) return fromSession;
  }

  const bearer = bearerToken(req.headers.authorization);
  if (bearer) {
    const fromToken = await lookupApiToken(bearer);
    if (fromToken) return fromToken;
  }

  return { user: null, session: null };
}

function bearerToken(header: string | undefined): string | null {
  if (header === undefined) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header);
  return match?.[1] ?? null;
}

export function sha256Hex(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

async function lookupSession(
  cookieToken: string,
  res: FastifyReply,
): Promise<ResolvedIdentity | null> {
  // Session logic (hash, expiry, disabled users, sliding refresh, last_seen
  // throttle, expired-row cleanup) lives in domain/auth/sessions.ts.
  const resolved = await resolveSession(cookieToken);
  if (resolved === null) return null;
  if (resolved.refreshed) {
    // Sliding refresh extended the row; re-issue the cookie (same opaque
    // token, fresh Max-Age) so the browser TTL follows the server row.
    setSessionCookie(res, cookieToken);
  }
  return { user: resolved.user, session: resolved.session };
}

async function lookupApiToken(token: string): Promise<ResolvedIdentity | null> {
  const rows = await db
    .select({ user: users, token: apiTokens })
    .from(apiTokens)
    .innerJoin(users, eq(apiTokens.userId, users.id))
    .where(eq(apiTokens.tokenHash, sha256Hex(token)))
    .limit(1);

  const row = rows[0];
  // A disabled user's tokens must not authenticate (acceptance: disabling
  // invalidates sessions AND tokens immediately — the check lives here, on
  // the per-request path, so there is nothing to sweep).
  if (!row || row.user.disabledAt !== null) return null;

  // Throttled last_used_at for tokens.list (at most once per 60s).
  const lastUsed = row.token.lastUsedAt;
  if (lastUsed === null || Date.now() - lastUsed.getTime() > LAST_USED_THROTTLE_MS) {
    await db
      .update(apiTokens)
      .set({ lastUsedAt: new Date() })
      .where(eq(apiTokens.tokenHash, row.token.tokenHash));
  }

  return { user: row.user, session: null };
}
