import { randomBytes } from "node:crypto";

import { and, eq } from "drizzle-orm";

import { db } from "../../db/client.js";
import { apiTokens } from "../../db/schema/index.js";
import { AppError } from "../../errors.js";
import { sha256Hex } from "./identity.js";

/**
 * User-issued API tokens (breadcrumb-raz.10, TECH_DESIGN T10).
 *
 * Token format: `bcp_` + base64url(32 random bytes) — 47 chars. The prefix
 * makes tokens greppable in logs/support requests (where they should never
 * be) and in the browser-extension's stored config. The DB stores only
 * sha256(token) hex (T11 Auth); the plaintext exists exactly once, in the
 * create() response.
 *
 * Scope is fixed to 'capture' today (apiTokenScope enum has one value);
 * wider scopes can be appended without a migration (T10 extension path).
 */

export const API_TOKEN_PREFIX = "bcp_";
/** base64url(32 bytes) is 43 chars; total 4 + 43 = 47. */
export const API_TOKEN_RE = /^bcp_[A-Za-z0-9_-]{43}$/;

export function isValidApiToken(token: string): boolean {
  return API_TOKEN_RE.test(token);
}

/** Generates the opaque token + its stored hash. The plaintext leaves this
 * function exactly once — the caller returns it to the user and never
 * persists or logs it. */
export function generateApiToken(): { token: string; tokenHash: string } {
  const token = API_TOKEN_PREFIX + randomBytes(32).toString("base64url");
  return { token, tokenHash: sha256Hex(token) };
}

/**
 * Creates a token row for the user and returns the plaintext token EXACTLY
 * ONCE. The hash is stored; the plaintext is only in the return value.
 */
export async function createApiToken(
  userId: string,
  name: string,
): Promise<{ token: string; row: typeof apiTokens.$inferSelect }> {
  const { token, tokenHash } = generateApiToken();
  const [row] = await db
    .insert(apiTokens)
    .values({ userId, tokenHash, name, scope: "capture" })
    .returning();
  if (row === undefined)
    throw new Error("createApiToken: insert returned no row");
  return { token, row };
}

/**
 * Revokes one of the CALLER's tokens. Unknown or foreign ids throw
 * NOT_FOUND (same non-leaking convention as the jobs router: a user cannot
 * probe another user's token ids).
 */
export async function revokeApiToken(
  userId: string,
  tokenId: string,
): Promise<void> {
  const [row] = await db
    .select({ id: apiTokens.id })
    .from(apiTokens)
    .where(and(eq(apiTokens.id, tokenId), eq(apiTokens.userId, userId)))
    .limit(1);
  if (row === undefined) {
    throw new AppError("NOT_FOUND", "api token not found");
  }
  await db.delete(apiTokens).where(eq(apiTokens.id, row.id));
}

/**
 * Revokes ANY token by id — the admin surface (specs/ui/admin-panel-brief.md
 * §10, G14). No ownership check: admin-gated at the tRPC procedure level,
 * not here. Deliberately separate from revokeApiToken rather than an
 * "admin bypass" flag on it — the two have different authorisation
 * stories and callers should not be able to blur them.
 */
export async function revokeApiTokenById(tokenId: string): Promise<void> {
  const [row] = await db
    .select({ id: apiTokens.id })
    .from(apiTokens)
    .where(eq(apiTokens.id, tokenId))
    .limit(1);
  if (row === undefined) {
    throw new AppError("NOT_FOUND", "api token not found");
  }
  await db.delete(apiTokens).where(eq(apiTokens.id, row.id));
}
