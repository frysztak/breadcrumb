import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";

import { notifications } from "../../db/schema/index.js";
import { AppError } from "../../errors.js";
import { protectedProcedure, t } from "../init.js";

// ---------------------------------------------------------------------------
// Cursor pagination: same "<created-at-text>_<id>" keyset as foods (raz.21).
// The timestamp side is the FULL-PRECISION text (created_at::text) — the
// driver truncates timestamptz to milliseconds when parsing Dates, and a
// ms-truncated cursor would exclude every row sharing the cursor row's
// millisecond. id breaks remaining ties, so pages are stable and gapless.
// ---------------------------------------------------------------------------

function encodeCursor(createdAtText: string, id: string): string {
  return `${createdAtText}_${id}`;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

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

/**
 * Notification inbox (breadcrumb-raz.14). All procedures are scoped to the
 * signed-in user; rows are created exclusively by the domain helper
 * notify() (domain/notifications), never by a procedure — the inbox is a
 * read/ack surface, not a write one.
 */
export const notificationsRouter = t.router({
  list: protectedProcedure
    .input(
      z.object({
        cursor: z.string().optional(),
        limit: z.number().int().min(1).max(50).default(25),
        unreadOnly: z.boolean().default(false),
      }),
    )
    .query(async ({ ctx, input }) => {
      const conditions = [eq(notifications.userId, ctx.user.id)];
      if (input.unreadOnly) conditions.push(isNull(notifications.readAt));
      if (input.cursor !== undefined) {
        const c = decodeCursor(input.cursor);
        conditions.push(
          sql`(${notifications.createdAt}, ${notifications.id}) < (${c.createdAtText}::timestamptz, ${c.id})`,
        );
      }

      const rows = await ctx.db
        .select({
          id: notifications.id,
          userId: notifications.userId,
          kind: notifications.kind,
          payload: notifications.payload,
          readAt: notifications.readAt,
          createdAt: notifications.createdAt,
          // Full-precision created_at::text for the cursor (see the header
          // comment): the driver's Date truncates to milliseconds, and a
          // ms-truncated cursor would silently skip every row sharing the
          // cursor row's millisecond (two notify() calls in one worker
          // transaction share transaction_timestamp() at microsecond
          // precision).
          createdAtText: sql<string>`${notifications.createdAt}::text`,
        })
        .from(notifications)
        .where(and(...conditions))
        .orderBy(desc(notifications.createdAt), desc(notifications.id))
        .limit(input.limit + 1);

      const hasMore = rows.length > input.limit;
      const page = hasMore ? rows.slice(0, input.limit) : rows;
      const last = page[page.length - 1];
      return {
        items: page.map(
          ({ id, userId, kind, payload, readAt, createdAt }) => ({
            id,
            userId,
            kind,
            payload,
            readAt,
            createdAt,
          }),
        ),
        nextCursor:
          hasMore && last !== undefined
            ? encodeCursor(last.createdAtText, last.id)
            : null,
      };
    }),

  markRead: protectedProcedure
    .input(
      z.object({
        ids: z.array(z.string().uuid()).min(1).max(100),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await ctx.db
        .update(notifications)
        .set({ readAt: new Date() })
        .where(
          and(
            eq(notifications.userId, ctx.user.id),
            inArray(notifications.id, input.ids),
          ),
        );
      return { ok: true };
    }),

  markAllRead: protectedProcedure.mutation(async ({ ctx }) => {
    await ctx.db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(
        and(
          eq(notifications.userId, ctx.user.id),
          isNull(notifications.readAt),
        ),
      );
    return { ok: true };
  }),

  unreadCount: protectedProcedure.query(async ({ ctx }) => {
    const [row] = await ctx.db
      .select({ count: sql<number>`count(*)::int` })
      .from(notifications)
      .where(
        and(
          eq(notifications.userId, ctx.user.id),
          isNull(notifications.readAt),
        ),
      );
    return row?.count ?? 0;
  }),
});
