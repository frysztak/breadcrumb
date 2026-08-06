import { createHash } from "node:crypto";

import { eq } from "drizzle-orm";
import type { FastifyRequest, FastifyReply } from "fastify";
import "@fastify/cookie";

import { config } from "./config.js";
import { db } from "./db/client.js";
import {
  apiTokens,
  users,
  type Session,
  type User,
} from "./db/schema/index.js";
import { resolveSession } from "./domain/auth/sessions.js";
import { setSessionCookie } from "./domain/auth/cookies.js";

/**
 * Per-request tRPC context (TECH_DESIGN T5). Created once per request by the
 * Fastify adapter; carries the DB handle, the resolved identity (cookie
 * session or Bearer API token — T10), a requestId for log correlation, and
 * the raw Fastify objects for anything that needs them (blob serving, upload
 * handling, cookie writes).
 */
export interface Context {
  db: typeof db;
  user: User | null;
  /** Session row when identity came from a cookie; null for API-token auth. */
  session: Session | null;
  requestId: string;
  req: FastifyRequest;
  res: FastifyReply;
}

export async function createContext(opts: {
  req: FastifyRequest;
  res: FastifyReply;
}): Promise<Context> {
  const { req, res } = opts;
  const { user, session } = await resolveIdentity(req, res);

  // Attach the resolved identity to the request-scoped logger so access and
  // error logs carry it (pino child binding; safe to call once per request).
  req.log = req.log.child({ userId: user?.id ?? null });

  return { db, user, session, requestId: req.id, req, res };
}

interface ResolvedIdentity {
  user: User | null;
  session: Session | null;
}

/**
 * Resolves identity from the session cookie first, then the
 * Authorization: Bearer <api-token> header (extension path, T10). Both store
 * only the SHA-256 hex of the opaque token (T11 Auth), never the token.
 */
async function resolveIdentity(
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

function sha256Hex(secret: string): string {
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
  if (!row || row.user.disabledAt !== null) return null;
  return { user: row.user, session: null };
}
