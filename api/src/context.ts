import type { FastifyRequest, FastifyReply } from "fastify";
import "@fastify/cookie";

import { db } from "./db/client.js";
import type { Session, User } from "./db/schema/index.js";
import { resolveIdentity } from "./domain/auth/identity.js";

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
