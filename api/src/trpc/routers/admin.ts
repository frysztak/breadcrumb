import { and, desc, eq, ilike, or, sql } from "drizzle-orm";
import { z } from "zod";

import type { Context } from "../../context.js";
import { users, type User } from "../../db/schema/index.js";
import { hashPassword } from "../../domain/auth/passwords.js";
import { revokeAllForUser } from "../../domain/auth/sessions.js";
import { AppError } from "../../errors.js";
import { adminProcedure, t } from "../init.js";
import { adminJobsRouter } from "./admin-jobs.js";
import { adminTokensRouter } from "./admin-tokens.js";

/**
 * Admin user management (breadcrumb-raz.10, TECH_DESIGN T10).
 *
 * Every procedure is adminProcedure — a non-admin caller gets FORBIDDEN
 * (acceptance). Registration is admin-creates-users (T10), so there is no
 * self-signup anywhere; users.create is how accounts get made.
 *
 * Deleting users is NOT supported (recipes, import history and notifications
 * reference them — import_jobs cascades, recipe_id set-nulls, but a delete
 * would still destroy history). Disable is the mechanism; the UI copy says
 * so.
 */

// The projection every admin read uses. password_hash never leaves the
// server (PublicUser discipline, extended to the admin surface: the admin
// sees everything EXCEPT the hash — there is no legitimate read of it).
const userAdminColumns = {
  id: users.id,
  email: users.email,
  displayName: users.displayName,
  role: users.role,
  uiLanguage: users.uiLanguage,
  unitPref: users.unitPref,
  disabledAt: users.disabledAt,
  createdAt: users.createdAt,
};

function toAdminUser(u: User) {
  return {
    id: u.id,
    email: u.email,
    displayName: u.displayName,
    role: u.role,
    uiLanguage: u.uiLanguage,
    unitPref: u.unitPref,
    disabledAt: u.disabledAt,
    createdAt: u.createdAt,
  };
}

// ---------------------------------------------------------------------------
// Cursor pagination: the same "<created-at-text>_<id>" keyset as the other
// list procedures (raz.21). Full-precision created_at::text on the cursor
// side, id breaking remaining ties — pages are stable and gapless.
// ---------------------------------------------------------------------------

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

const roleSchema = z.enum(["admin", "user"]);
const languageSchema = z
  .string()
  .regex(
    /^[a-z]{2}$/,
    "uiLanguage must be an ISO 639-1 code (two lowercase letters)",
  );
const unitPrefSchema = z.enum(["metric", "imperial"]);

/** Resolves a user row for the admin surface, NOT_FOUND for unknown ids. */
async function requireUser(
  ctx: Context & { user: NonNullable<Context["user"]> },
  id: string,
): Promise<User> {
  const [row] = await ctx.db
    .select()
    .from(users)
    .where(eq(users.id, id))
    .limit(1);
  if (row === undefined) throw new AppError("NOT_FOUND", "user not found");
  return row;
}

export const adminRouter = t.router({
  users: t.router({
    list: adminProcedure
      .input(
        z.object({
          cursor: z.string().optional(),
          /** Email/display-name substring filter (case-insensitive). */
          q: z.string().trim().max(100).optional(),
          limit: z.number().int().min(1).max(100).default(25),
        }),
      )
      .query(async ({ ctx, input }) => {
        const conditions = [];
        if (input.q !== undefined && input.q !== "") {
          conditions.push(
            or(
              ilike(users.email, `%${input.q}%`),
              ilike(users.displayName, `%${input.q}%`),
            ),
          );
        }
        if (input.cursor !== undefined) {
          const c = decodeCursor(input.cursor);
          conditions.push(
            sql`(${users.createdAt}, ${users.id}) < (${c.createdAtText}::timestamptz, ${c.id})`,
          );
        }

        const rows = await ctx.db
          .select({
            ...userAdminColumns,
            // Full-precision created_at::text for the cursor.
            createdAtText: sql<string>`${users.createdAt}::text`,
          })
          .from(users)
          .where(conditions.length > 0 ? and(...conditions) : undefined)
          .orderBy(desc(users.createdAt), desc(users.id))
          .limit(input.limit + 1);

        const hasMore = rows.length > input.limit;
        const page = hasMore ? rows.slice(0, input.limit) : rows;
        const last = page[page.length - 1];
        return {
          items: page.map((row) => ({
            id: row.id,
            email: row.email,
            displayName: row.displayName,
            role: row.role,
            uiLanguage: row.uiLanguage,
            unitPref: row.unitPref,
            disabledAt: row.disabledAt,
            createdAt: row.createdAt,
          })),
          nextCursor:
            hasMore && last !== undefined
              ? encodeCursor(last.createdAtText, last.id)
              : null,
        };
      }),

    create: adminProcedure
      .input(
        z.object({
          email: z.string().trim().toLowerCase().email(),
          displayName: z.string().trim().min(1).max(100),
          password: z.string().min(10),
          role: roleSchema.default("user"),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const [existing] = await ctx.db
          .select({ id: users.id })
          .from(users)
          .where(eq(users.email, input.email))
          .limit(1);
        if (existing !== undefined) {
          throw new AppError("CONFLICT", `user ${input.email} already exists`);
        }

        const passwordHash = await hashPassword(input.password);
        const [row] = await ctx.db
          .insert(users)
          .values({
            email: input.email,
            displayName: input.displayName,
            passwordHash,
            role: input.role,
          })
          .returning();
        if (row === undefined) {
          throw new Error("admin.users.create: insert returned no row");
        }
        return toAdminUser(row);
      }),

    update: adminProcedure
      .input(
        z.object({
          id: z.string().uuid(),
          displayName: z.string().trim().min(1).max(100).optional(),
          role: roleSchema.optional(),
          uiLanguage: languageSchema.optional(),
          unitPref: unitPrefSchema.optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        await requireUser(ctx, input.id);
        const [row] = await ctx.db
          .update(users)
          .set({
            ...(input.displayName !== undefined
              ? { displayName: input.displayName }
              : {}),
            ...(input.role !== undefined ? { role: input.role } : {}),
            ...(input.uiLanguage !== undefined
              ? { uiLanguage: input.uiLanguage }
              : {}),
            ...(input.unitPref !== undefined
              ? { unitPref: input.unitPref }
              : {}),
          })
          .where(eq(users.id, input.id))
          .returning();
        if (row === undefined)
          throw new AppError("NOT_FOUND", "user not found");
        return toAdminUser(row);
      }),

    disable: adminProcedure
      .input(z.object({ id: z.string().uuid() }))
      .mutation(async ({ ctx, input }) => {
        if (input.id === ctx.user.id) {
          throw new AppError(
            "VALIDATION",
            "you cannot disable your own account",
          );
        }
        const user = await requireUser(ctx, input.id);
        const [row] = await ctx.db
          .update(users)
          .set({ disabledAt: new Date() })
          .where(eq(users.id, user.id))
          .returning();
        // Revoke every session: a disabled user is signed out immediately
        // everywhere (acceptance). API tokens stop authenticating on the
        // per-request disabledAt check (identity.ts) — no rows to sweep.
        await revokeAllForUser(user.id);
        if (row === undefined)
          throw new AppError("NOT_FOUND", "user not found");
        return toAdminUser(row);
      }),

    enable: adminProcedure
      .input(z.object({ id: z.string().uuid() }))
      .mutation(async ({ ctx, input }) => {
        const user = await requireUser(ctx, input.id);
        const [row] = await ctx.db
          .update(users)
          .set({ disabledAt: null })
          .where(eq(users.id, user.id))
          .returning();
        if (row === undefined)
          throw new AppError("NOT_FOUND", "user not found");
        return toAdminUser(row);
      }),

    resetPassword: adminProcedure
      .input(
        z.object({
          id: z.string().uuid(),
          newPassword: z.string().min(10),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const user = await requireUser(ctx, input.id);
        const passwordHash = await hashPassword(input.newPassword);
        const [row] = await ctx.db
          .update(users)
          .set({ passwordHash })
          .where(eq(users.id, user.id))
          .returning();
        // Revoke all sessions: a reset password signs the user out
        // everywhere (the old password is dead; so are its cookies).
        await revokeAllForUser(user.id);
        if (row === undefined)
          throw new AppError("NOT_FOUND", "user not found");
        return toAdminUser(row);
      }),
  }),

  jobs: adminJobsRouter,
  tokens: adminTokensRouter,
});
