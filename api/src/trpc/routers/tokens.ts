import { desc, eq } from "drizzle-orm";
import { z } from "zod";

import { apiTokens } from "../../db/schema/index.js";
import { createApiToken, revokeApiToken } from "../../domain/auth/tokens.js";
import { protectedProcedure, t } from "../init.js";

/**
 * User-issued API tokens (breadcrumb-raz.10, T10). protectedProcedure — a
 * user manages ONLY their own tokens; there is no admin surface (admins
 * disable users, they do not mint tokens for them).
 *
 * The plaintext token exists exactly once, in create()'s response; list()
 * returns the row metadata (id, name, scope, createdAt, lastUsedAt) and the
 * DB stores only the SHA-256 hash (identity.ts resolves the Authorization
 * header against that hash).
 */
export const tokensRouter = t.router({
  list: protectedProcedure.query(async ({ ctx }) => {
    const rows = await ctx.db
      .select({
        id: apiTokens.id,
        name: apiTokens.name,
        scope: apiTokens.scope,
        createdAt: apiTokens.createdAt,
        lastUsedAt: apiTokens.lastUsedAt,
      })
      .from(apiTokens)
      .where(eq(apiTokens.userId, ctx.user.id))
      .orderBy(desc(apiTokens.createdAt), desc(apiTokens.id));
    return { items: rows };
  }),

  /** Mints a capture-scoped token; returns the plaintext EXACTLY ONCE. */
  create: protectedProcedure
    .input(z.object({ name: z.string().trim().min(1).max(100) }))
    .mutation(async ({ ctx, input }) => {
      const { token, row } = await createApiToken(ctx.user.id, input.name);
      return {
        token,
        id: row.id,
        name: row.name,
        scope: row.scope,
        createdAt: row.createdAt,
        lastUsedAt: row.lastUsedAt,
      };
    }),

  /** Revokes one of the caller's tokens. Foreign ids are NOT_FOUND. */
  revoke: protectedProcedure
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      await revokeApiToken(ctx.user.id, input.id);
      return { ok: true };
    }),
});
