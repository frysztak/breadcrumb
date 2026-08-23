import { and, desc, eq, ilike, or, sql } from "drizzle-orm";
import { z } from "zod";

import { apiTokens, users } from "../../db/schema/index.js";
import { revokeApiTokenById } from "../../domain/auth/tokens.js";
import { AppError } from "../../errors.js";
import { adminProcedure, t } from "../init.js";

/**
 * Admin API keys (specs/ui/admin-panel-brief.md §10, G14). Instance-wide
 * read + revoke of any user's capture token. `tokens.ts` stays
 * caller-scoped by design (§10.2: admins disable accounts, they do not
 * mint credentials for other people) — this is oversight only.
 *
 * `list` is called twice from the client with different inputs, not
 * duplicated: unfiltered (§10a, the instance-wide table, grouped by owner
 * client-side) and `userId`-filtered (§10d, embedded in a user's admin
 * detail drawer) — "design the list once, place it twice."
 */

function encodeCursor(createdAtText: string, id: string): string {
  return `${createdAtText}_${id}`;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function decodeCursor(cursor: string): { createdAtText: string; id: string } {
  const [ts, id, ...rest] = cursor.split("_");
  if (ts === undefined || id === undefined || rest.length > 0) {
    throw new AppError("VALIDATION", "invalid cursor");
  }
  if (Number.isNaN(Date.parse(ts)) || !UUID_RE.test(id)) {
    throw new AppError("VALIDATION", "invalid cursor");
  }
  return { createdAtText: ts, id };
}

export const adminTokensRouter = t.router({
  list: adminProcedure
    .input(
      z.object({
        cursor: z.string().optional(),
        /** Token name / owner name / owner email substring filter. */
        q: z.string().trim().max(100).optional(),
        /** Scopes the list to one user — the §10d embedded view. */
        userId: z.string().uuid().optional(),
        limit: z.number().int().min(1).max(100).default(50),
      }),
    )
    .query(async ({ ctx, input }) => {
      const conditions = [];
      if (input.userId !== undefined) {
        conditions.push(eq(apiTokens.userId, input.userId));
      }
      if (input.q !== undefined && input.q !== "") {
        conditions.push(
          or(
            ilike(apiTokens.name, `%${input.q}%`),
            ilike(users.displayName, `%${input.q}%`),
            ilike(users.email, `%${input.q}%`),
          ),
        );
      }
      if (input.cursor !== undefined) {
        const c = decodeCursor(input.cursor);
        conditions.push(
          sql`(${apiTokens.createdAt}, ${apiTokens.id}) < (${c.createdAtText}::timestamptz, ${c.id})`,
        );
      }

      const rows = await ctx.db
        .select({
          id: apiTokens.id,
          name: apiTokens.name,
          scope: apiTokens.scope,
          createdAt: apiTokens.createdAt,
          lastUsedAt: apiTokens.lastUsedAt,
          ownerId: users.id,
          ownerName: users.displayName,
          ownerEmail: users.email,
          ownerDisabledAt: users.disabledAt,
          createdAtText: sql<string>`${apiTokens.createdAt}::text`,
        })
        .from(apiTokens)
        // Not left: userId is a NOT NULL FK (cascade delete), so a token
        // row never outlives its owner.
        .innerJoin(users, eq(users.id, apiTokens.userId))
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .orderBy(desc(apiTokens.createdAt), desc(apiTokens.id))
        .limit(input.limit + 1);

      const hasMore = rows.length > input.limit;
      const page = hasMore ? rows.slice(0, input.limit) : rows;
      const last = page[page.length - 1];
      return {
        items: page.map((row) => ({
          id: row.id,
          name: row.name,
          scope: row.scope,
          createdAt: row.createdAt,
          lastUsedAt: row.lastUsedAt,
          owner: {
            id: row.ownerId,
            displayName: row.ownerName,
            email: row.ownerEmail,
            disabledAt: row.ownerDisabledAt,
          },
        })),
        nextCursor:
          hasMore && last !== undefined
            ? encodeCursor(last.createdAtText, last.id)
            : null,
      };
    }),

  /** Deletes any token by id — no minting counterpart here on purpose
   * (§10.2: not this surface's job). */
  revoke: adminProcedure
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ input }) => {
      await revokeApiTokenById(input.id);
      return { ok: true };
    }),
});
