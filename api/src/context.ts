import { createHash } from "node:crypto";

import { and, eq, gt } from "drizzle-orm";
import type { FastifyRequest, FastifyReply } from "fastify";
import "@fastify/cookie";

import { config } from "./config.js";
import { db } from "./db/client.js";
import {
  apiTokens,
  sessions,
  users,
  type Session,
  type User,
} from "./db/schema/index.js";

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
  const { user, session } = await resolveIdentity(req);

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
async function resolveIdentity(req: FastifyRequest): Promise<ResolvedIdentity> {
  const cookieToken = req.cookies?.[config.SESSION_COOKIE_NAME];
  if (typeof cookieToken === "string" && cookieToken !== "") {
    const fromSession = await lookupSession(cookieToken);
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
): Promise<ResolvedIdentity | null> {
  const rows = await db
    .select({ user: users, session: sessions })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(
      and(
        eq(sessions.tokenHash, sha256Hex(cookieToken)),
        gt(sessions.expiresAt, new Date()),
      ),
    )
    .limit(1);

  const row = rows[0];
  if (!row || row.user.disabledAt !== null) return null;
  return { user: row.user, session: row.session };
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
