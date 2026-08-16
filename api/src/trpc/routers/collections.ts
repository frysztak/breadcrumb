import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";

import type { Context } from "../../context.js";
import {
  collectionRecipes,
  collections,
  recipes,
} from "../../db/schema/index.js";
import { AppError } from "../../errors.js";
import { recipeCardSelect } from "../../domain/recipes/card.js";
import { protectedProcedure, t } from "../init.js";

/** The context after protectedProcedure: a signed-in user. */
type AuthedContext = Context & { user: NonNullable<Context["user"]> };

/**
 * Collections router (breadcrumb-raz.17, TECH_DESIGN T5, DESIGN §10):
 * per-user MANUAL collections only in Foundation — kind='smart' exists in
 * the schema but is Phase 2+ (the rule column stays untouched here).
 *
 * Authorisation: owner only on EVERY procedure, reads included — admins get
 * no special access to another user's collections. A non-owner gets
 * NOT_FOUND, not FORBIDDEN: collections are invisible outside the owner
 * (acceptance), so their existence must not leak.
 *
 * Ordering: manual position on collection_recipes. addRecipes appends at
 * the end (duplicates ignored — both within the input and rows already
 * present); reorder rewrites positions from a FULL ordering; byId pages by
 * position.
 */

// Column refs inside the subquery are LITERAL, not ${col} interpolations —
// same qualified-identifier rule as foods.ts's usageCountExpr (drizzle
// renders interpolated columns unqualified inside raw templates).
const recipeCountExpr = sql<number>`(
  select count(*)::int from ${collectionRecipes}
  where ${sql.raw(`"collection_recipes"."collection_id"`)} = ${sql.raw(`"collections"."id"`)}
)`;

/** Owner-only load, reads included (acceptance: invisible to other users). */
async function requireOwnedCollection(
  ctx: AuthedContext,
  id: string,
): Promise<typeof collections.$inferSelect> {
  const [row] = await ctx.db
    .select()
    .from(collections)
    .where(
      and(eq(collections.id, id), eq(collections.ownerUserId, ctx.user.id)),
    )
    .limit(1);
  if (row === undefined) {
    throw new AppError("NOT_FOUND", "collection not found");
  }
  return row;
}

// ---------------------------------------------------------------------------
// byId cursor: "<position>_<recipeId>" — position is an int, the recipe id a
// UUID, so "_" splitting is unambiguous. Keyset (position ASC, recipe_id
// ASC).
// ---------------------------------------------------------------------------

function encodeCursor(position: number, recipeId: string): string {
  return `${position}_${recipeId}`;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function decodeCursor(cursor: string): { position: number; recipeId: string } {
  const [pos, id, ...rest] = cursor.split("_");
  if (
    pos === undefined ||
    id === undefined ||
    rest.length > 0 ||
    !/^\d+$/.test(pos) ||
    !UUID_RE.test(id)
  ) {
    throw new AppError("VALIDATION", "invalid cursor");
  }
  return { position: Number(pos), recipeId: id };
}

export const collectionsRouter = t.router({
  /** The caller's collections with recipe counts. */
  list: protectedProcedure.query(async ({ ctx }) => {
    const rows = await ctx.db
      .select({
        id: collections.id,
        name: collections.name,
        kind: collections.kind,
        recipeCount: recipeCountExpr,
      })
      .from(collections)
      .where(eq(collections.ownerUserId, ctx.user.id))
      .orderBy(asc(collections.name), asc(collections.id));
    return { items: rows };
  }),

  /** The collection plus its ordered recipes as library-grid cards,
   * cursor-paginated on position. */
  byId: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        cursor: z.string().optional(),
        limit: z.number().int().min(1).max(100).default(40),
      }),
    )
    .query(async ({ ctx, input }) => {
      const collection = await requireOwnedCollection(ctx, input.id);

      const conditions = [eq(collectionRecipes.collectionId, input.id)];
      if (input.cursor !== undefined) {
        const c = decodeCursor(input.cursor);
        conditions.push(sql`(
          ${collectionRecipes.position}, ${collectionRecipes.recipeId}
        ) > (${c.position}, ${c.recipeId})`);
      }

      const rows = await ctx.db
        .select({
          position: collectionRecipes.position,
          ...recipeCardSelect,
          // Archived recipes stay members but must not render as normal
          // cards — the flag lets the UI grey them out (or hide them).
          archivedAt: recipes.archivedAt,
        })
        .from(collectionRecipes)
        .innerJoin(recipes, eq(recipes.id, collectionRecipes.recipeId))
        .where(and(...conditions))
        .orderBy(
          asc(collectionRecipes.position),
          asc(collectionRecipes.recipeId),
        )
        .limit(input.limit + 1);

      const hasMore = rows.length > input.limit;
      const page = hasMore ? rows.slice(0, input.limit) : rows;
      const last = page[page.length - 1];
      return {
        collection: {
          id: collection.id,
          name: collection.name,
          kind: collection.kind,
        },
        items: page.map(
          ({
            id,
            title,
            servings,
            state,
            createdAt,
            tags,
            mainImageThumbUrl,
            archivedAt,
          }) => ({
            id,
            title,
            servings,
            state,
            createdAt,
            tags,
            mainImageThumbUrl,
            archived: archivedAt !== null,
          }),
        ),
        nextCursor:
          hasMore && last !== undefined
            ? encodeCursor(last.position, last.id)
            : null,
      };
    }),

  create: protectedProcedure
    .input(z.object({ name: z.string().trim().min(1).max(200) }))
    .mutation(async ({ ctx, input }) => {
      const [row] = await ctx.db
        .insert(collections)
        .values({ ownerUserId: ctx.user.id, name: input.name })
        .returning({
          id: collections.id,
          name: collections.name,
          kind: collections.kind,
        });
      if (row === undefined) {
        throw new Error("collections.create: insert returned no row");
      }
      return { collection: row };
    }),

  rename: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        name: z.string().trim().min(1).max(200),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await requireOwnedCollection(ctx, input.id);
      const [row] = await ctx.db
        .update(collections)
        .set({ name: input.name })
        .where(eq(collections.id, input.id))
        .returning({
          id: collections.id,
          name: collections.name,
          kind: collections.kind,
        });
      if (row === undefined) {
        throw new AppError("NOT_FOUND", "collection not found");
      }
      return { collection: row };
    }),

  delete: protectedProcedure
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      await requireOwnedCollection(ctx, input.id);
      await ctx.db.delete(collections).where(eq(collections.id, input.id));
      return { ok: true };
    }),

  /** Appends at the end, ignoring duplicates (in-input and already-present).
   * Positions may gain gaps when dupes are skipped — position is an ordering
   * key, not a dense sequence. The collection-row lock serialises concurrent
   * appends so two writers cannot claim the same positions. */
  addRecipes: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        recipeIds: z.array(z.string().uuid()).min(1).max(500),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await requireOwnedCollection(ctx, input.id);
      const ids = [...new Set(input.recipeIds)];

      // Pre-check existence: the insert's FK would otherwise fail the
      // statement (and the harness's single-connection pool cannot survive a
      // failed statement). The FK still backstops the delete-between race.
      const existing = await ctx.db
        .select({ id: recipes.id })
        .from(recipes)
        .where(inArray(recipes.id, ids));
      if (existing.length !== ids.length) {
        throw new AppError("NOT_FOUND", "recipe not found");
      }

      return ctx.db.transaction(async (tx) => {
        const [owned] = await tx
          .select({ id: collections.id })
          .from(collections)
          .where(
            and(
              eq(collections.id, input.id),
              eq(collections.ownerUserId, ctx.user.id),
            ),
          )
          .for("update")
          .limit(1);
        if (owned === undefined) {
          throw new AppError("NOT_FOUND", "collection not found");
        }
        const [maxRow] = await tx
          .select({
            max: sql<number>`coalesce(max(${collectionRecipes.position}), -1)`,
          })
          .from(collectionRecipes)
          .where(eq(collectionRecipes.collectionId, input.id));
        let next = (maxRow?.max ?? -1) + 1;
        if (ids.length > 0) {
          await tx
            .insert(collectionRecipes)
            .values(
              ids.map((recipeId) => ({
                collectionId: input.id,
                recipeId,
                position: next++,
              })),
            )
            // Already-member rows conflict on the PK — skip, never error.
            .onConflictDoNothing();
        }
        return { ok: true };
      });
    }),

  /** Removes the given recipes; recipes not in the collection are a no-op. */
  removeRecipes: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        recipeIds: z.array(z.string().uuid()).min(1).max(500),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await requireOwnedCollection(ctx, input.id);
      const ids = [...new Set(input.recipeIds)];
      await ctx.db
        .delete(collectionRecipes)
        .where(
          and(
            eq(collectionRecipes.collectionId, input.id),
            inArray(collectionRecipes.recipeId, ids),
          ),
        );
      return { ok: true };
    }),

  /** Rewrites positions from the supplied FULL ordering. The input must be
   * exactly the current membership (permutation) — anything else would
   * silently drop or invent membership, so it is a VALIDATION error.
   * The membership read, the permutation check and the rewrite run in ONE
   * transaction under the same collections-row lock addRecipes takes: a
   * concurrent addRecipes landing after the read would otherwise have its
   * new rows silently deleted by the rewrite. */
  reorder: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        recipeIds: z.array(z.string().uuid()).max(500),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (new Set(input.recipeIds).size !== input.recipeIds.length) {
        throw new AppError("VALIDATION", "reorder must not repeat recipes");
      }

      return ctx.db.transaction(async (tx) => {
        const [owned] = await tx
          .select({ id: collections.id })
          .from(collections)
          .where(
            and(
              eq(collections.id, input.id),
              eq(collections.ownerUserId, ctx.user.id),
            ),
          )
          .for("update")
          .limit(1);
        if (owned === undefined) {
          throw new AppError("NOT_FOUND", "collection not found");
        }

        const current = await tx
          .select({ recipeId: collectionRecipes.recipeId })
          .from(collectionRecipes)
          .where(eq(collectionRecipes.collectionId, input.id));
        const currentSorted = current.map((r) => r.recipeId).sort();
        const suppliedSorted = [...input.recipeIds].sort();
        if (
          currentSorted.length !== suppliedSorted.length ||
          currentSorted.some((id, i) => id !== suppliedSorted[i])
        ) {
          throw new AppError(
            "VALIDATION",
            "reorder must supply the full collection ordering",
          );
        }

        await tx
          .delete(collectionRecipes)
          .where(eq(collectionRecipes.collectionId, input.id));
        if (input.recipeIds.length > 0) {
          await tx.insert(collectionRecipes).values(
            input.recipeIds.map((recipeId, position) => ({
              collectionId: input.id,
              recipeId,
              position,
            })),
          );
        }
        return { ok: true };
      });
    }),
});
