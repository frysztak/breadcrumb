import { and, desc, eq, exists, ilike, isNotNull, isNull, sql } from "drizzle-orm";
import { z } from "zod";

import type { Context } from "../../context.js";
import type { DbTx } from "../../db/client.js";
import {
  blobs,
  ingredientLines,
  recipeImages,
  recipes,
  recipeTags,
  steps,
  tags,
} from "../../db/schema/index.js";
import { loadRecipe } from "../../domain/recipes/load.js";
import {
  recipeInputSchema,
  type RecipeInput,
} from "../../domain/recipes/schemas.js";
import { resolveTags } from "../../domain/recipes/tags.js";
import { AppError } from "../../errors.js";
import { protectedProcedure, t } from "../init.js";

/** The context after protectedProcedure: a signed-in user. */
type AuthedContext = Context & { user: NonNullable<Context["user"]> };

/**
 * Recipe CRUD (breadcrumb-raz.16, TECH_DESIGN T4/T5) — the core every other
 * feature hangs off. Ordering decision (breadcrumb-b0d): date-added is the
 * ONLY order in Phase 1, so list has ONE keyset key (created_at desc, id)
 * and no sort parameter.
 *
 * Write discipline (T4 note): every write bumps version + updated_at in the
 * same statement; update is LAST-WRITE-WINS per DESIGN §11 — the write always
 * succeeds, and a version mismatch returns { stale: true } for the UI to
 * surface, never a conflict.
 */

// ---------------------------------------------------------------------------
// Cursor pagination: the shared "<created-at-text>_<id>" keyset (raz.21).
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

/** Card projection aggregates: tag names and the main-image thumb URL.
 * NOTE: column refs inside these raw templates are FULLY-QUALIFIED literals
 * (sql.raw), NOT ${col} interpolations — drizzle renders interpolated
 * columns unqualified inside a raw template, and an unqualified "id"
 * becomes ambiguous across the joins (the exact pitfall documented in
 * foods.ts's usageCountExpr). */
const cardTagsExpr = sql<string[]>`(
  select coalesce(array_agg(${sql.raw(`"tags"."name"`)} order by ${sql.raw(`"tags"."name"`)}), '{}'::text[])
  from ${recipeTags}
  join ${tags} on ${sql.raw(`"tags"."id"`)} = ${sql.raw(`"recipe_tags"."tag_id"`)}
  where ${sql.raw(`"recipe_tags"."recipe_id"`)} = ${sql.raw(`"recipes"."id"`)}
)`;

const cardThumbExpr = sql<string | null>`(
  select case when ${sql.raw(`"blobs"."thumb_key"`)} is not null
    then '/api/blobs/' || ${sql.raw(`"blobs"."id"`)}::text || '/thumb'
  end
  from ${recipeImages}
  join ${blobs} on ${sql.raw(`"blobs"."id"`)} = ${sql.raw(`"recipe_images"."blob_id"`)}
  where ${sql.raw(`"recipe_images"."id"`)} = ${sql.raw(`"recipes"."main_image_id"`)}
)`;

const cardColumns = {
  id: recipes.id,
  title: recipes.title,
  servings: recipes.servings,
  state: recipes.state,
  createdAt: recipes.createdAt,
};

async function requireRecipe(
  ctx: AuthedContext,
  recipeId: string,
): Promise<NonNullable<typeof recipes.$inferSelect>> {
  const [recipe] = await ctx.db
    .select()
    .from(recipes)
    .where(eq(recipes.id, recipeId))
    .limit(1);
  if (recipe === undefined) throw new AppError("NOT_FOUND", "recipe not found");
  return recipe;
}

/**
 * Writes one recipe document's child rows (steps, ingredient lines, tag
 * links) inside the caller's transaction — the recipe row itself is written
 * by create/update so its version bump is one statement with its own fields.
 * Unquantified lines (both quantities NULL) and unmatched foods (food_id
 * NULL) are persisted verbatim, never rejected (raz.16 rule).
 *
 * Empty collections are a NO-OP, not an error: a notes-only recipe or an
 * update that clears all steps/lines is a valid document. drizzle's
 * .values([]) throws "at least one value", so every insert is guarded —
 * the tags insert below already was; steps/ingredients must be too.
 */
async function writeDocument(tx: DbTx, recipeId: string, input: RecipeInput): Promise<void> {
  if (input.steps.length > 0) {
    await tx
      .insert(steps)
      .values(input.steps.map((s) => ({ recipeId, position: s.position, text: s.text })));
  }
  if (input.ingredients.length > 0) {
    await tx
      .insert(ingredientLines)
      .values(
        input.ingredients.map((l) => ({
          recipeId,
          position: l.position,
          quantityMin: l.quantityMin ?? null,
          quantityMax: l.quantityMax ?? null,
          quantityRaw: l.quantityRaw ?? null,
          unit: l.unit ?? null,
          foodId: l.foodId ?? null,
          prepNote: l.prepNote ?? null,
          rawText: l.rawText,
          matchState: l.matchState,
        })),
      );
  }
  const tagRows = await resolveTags(tx, input.tags);
  if (tagRows.length > 0) {
    await tx
      .insert(recipeTags)
      .values(tagRows.map((tag) => ({ recipeId, tagId: tag.id })));
  }
}

export const recipesRouter = t.router({
  /** Library grid cards: id, title, servings, main thumb, tags, state,
   * created_at — newest first, one keyset, no sort parameter (raz-b0d). */
  list: protectedProcedure
    .input(
      z.object({
        cursor: z.string().optional(),
        limit: z.number().int().min(1).max(100).default(40),
        /** Title substring filter (case-insensitive). */
        q: z.string().trim().max(200).optional(),
        /** AND filter: every listed recipe has ALL of these tags. */
        tagIds: z.array(z.string().uuid()).max(20).optional(),
        state: z.enum(["draft", "reviewed"]).optional(),
        /** true = only archived; default = only active (acceptance). */
        archived: z.boolean().optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const conditions = [
        input.archived === true
          ? isNotNull(recipes.archivedAt)
          : isNull(recipes.archivedAt),
      ];
      if (input.q !== undefined && input.q !== "") {
        conditions.push(ilike(recipes.title, `%${input.q}%`));
      }
      if (input.state !== undefined) {
        conditions.push(eq(recipes.state, input.state));
      }
      for (const tagId of input.tagIds ?? []) {
        conditions.push(
          exists(
            ctx.db
              .select({ one: sql`1` })
              .from(recipeTags)
              .where(
                and(
                  eq(recipeTags.recipeId, recipes.id),
                  eq(recipeTags.tagId, tagId),
                ),
              ),
          ),
        );
      }
      if (input.cursor !== undefined) {
        const c = decodeCursor(input.cursor);
        conditions.push(
          sql`(${recipes.createdAt}, ${recipes.id}) < (${c.createdAtText}::timestamptz, ${c.id})`,
        );
      }

      const rows = await ctx.db
        .select({
          ...cardColumns,
          tags: cardTagsExpr,
          mainImageThumbUrl: cardThumbExpr,
          // Full-precision created_at::text for the cursor.
          createdAtText: sql<string>`${recipes.createdAt}::text`,
        })
        .from(recipes)
        .where(and(...conditions))
        .orderBy(desc(recipes.createdAt), desc(recipes.id))
        .limit(input.limit + 1);

      const hasMore = rows.length > input.limit;
      const page = hasMore ? rows.slice(0, input.limit) : rows;
      const last = page[page.length - 1];
      return {
        items: page.map((row) => ({
          id: row.id,
          title: row.title,
          servings: row.servings,
          mainImageThumbUrl: row.mainImageThumbUrl,
          tags: row.tags,
          state: row.state,
          createdAt: row.createdAt,
        })),
        nextCursor:
          hasMore && last !== undefined
            ? encodeCursor(last.createdAtText, last.id)
            : null,
      };
    }),

  /** The full document: recipe + steps + lines (with food names) + tags +
   * images + sources + version. */
  byId: protectedProcedure
    .input(z.object({ id: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const recipe = await loadRecipe(ctx.db, input.id);
      if (recipe === null) throw new AppError("NOT_FOUND", "recipe not found");
      return recipe;
    }),

  /** One transaction: recipe + steps + lines + tag links. Returns the full
   * recipe (the editor gets the ids it needs immediately). */
  create: protectedProcedure
    .input(recipeInputSchema)
    .mutation(async ({ ctx, input }) => {
      const recipeId = await ctx.db.transaction(async (tx) => {
        const [row] = await tx
          .insert(recipes)
          .values({
            title: input.title,
            language: input.language ?? null,
            servings: input.servings ?? null,
            notes: input.notes ?? null,
            state: input.state,
            authorUserId: ctx.user.id,
          })
          .returning({ id: recipes.id });
        if (row === undefined) throw new Error("recipes.create: no row");
        await writeDocument(tx, row.id, input);
        return row.id;
      });
      const recipe = await loadRecipe(ctx.db, recipeId);
      // The transaction just created it — a null load is a programming error.
      if (recipe === null) {
        throw new Error("recipes.create: loadRecipe returned null after insert");
      }
      return recipe;
    }),

  /**
   * LAST-WRITE-WINS (DESIGN §11): the write ALWAYS succeeds. When the
   * supplied version !== the stored version the save still happens, version
   * bumps, and { stale: true } is returned so the UI can say "this changed
   * while you were editing". Steps + lines + tags are replaced wholesale
   * (delete + reinsert) — the editor posts the whole document.
   */
  update: protectedProcedure
    .input(
      z.object({ id: z.string().uuid(), version: z.number().int().min(1), patch: recipeInputSchema }),
    )
    .mutation(async ({ ctx, input }) => {
      const stored = await requireRecipe(ctx, input.id);
      const stale = input.version !== stored.version;
      const nextVersion = stored.version + 1;

      await ctx.db.transaction(async (tx) => {
        const [row] = await tx
          .update(recipes)
          .set({
            title: input.patch.title,
            language: input.patch.language ?? null,
            servings: input.patch.servings ?? null,
            notes: input.patch.notes ?? null,
            state: input.patch.state,
            version: nextVersion,
            updatedAt: new Date(),
          })
          .where(eq(recipes.id, input.id))
          .returning({ id: recipes.id });
        if (row === undefined) throw new Error("recipes.update: no row");

        await tx.delete(steps).where(eq(steps.recipeId, input.id));
        await tx.delete(ingredientLines).where(eq(ingredientLines.recipeId, input.id));
        await tx.delete(recipeTags).where(eq(recipeTags.recipeId, input.id));
        await writeDocument(tx, input.id, input.patch);
      });

      const recipe = await loadRecipe(ctx.db, input.id);
      if (recipe === null) throw new AppError("NOT_FOUND", "recipe not found");
      return { recipe, stale };
    }),

  archive: protectedProcedure
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const stored = await requireRecipe(ctx, input.id);
      await ctx.db
        .update(recipes)
        .set({ archivedAt: new Date(), version: stored.version + 1, updatedAt: new Date() })
        .where(eq(recipes.id, input.id));
      return { ok: true };
    }),

  unarchive: protectedProcedure
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const stored = await requireRecipe(ctx, input.id);
      await ctx.db
        .update(recipes)
        .set({ archivedAt: null, version: stored.version + 1, updatedAt: new Date() })
        .where(eq(recipes.id, input.id));
      return { ok: true };
    }),

  /** Hard delete, cascades. Admin or the importer ONLY (raz.16 rule). */
  delete: protectedProcedure
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const recipe = await requireRecipe(ctx, input.id);
      const isAdmin = ctx.user.role === "admin";
      const isImporter = recipe.importedByUserId === ctx.user.id;
      if (!isAdmin && !isImporter) {
        throw new AppError(
          "FORBIDDEN",
          "only admins or the importer can delete a recipe",
        );
      }
      await ctx.db.delete(recipes).where(eq(recipes.id, input.id));
      return { ok: true };
    }),

  setMainImage: protectedProcedure
    .input(z.object({ id: z.string().uuid(), recipeImageId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const stored = await requireRecipe(ctx, input.id);
      const [image] = await ctx.db
        .select({ id: recipeImages.id })
        .from(recipeImages)
        .where(
          and(
            eq(recipeImages.id, input.recipeImageId),
            eq(recipeImages.recipeId, input.id),
          ),
        )
        .limit(1);
      if (image === undefined) {
        throw new AppError("NOT_FOUND", "image does not belong to the recipe");
      }
      await ctx.db
        .update(recipes)
        .set({
          mainImageId: image.id,
          version: stored.version + 1,
          updatedAt: new Date(),
        })
        .where(eq(recipes.id, input.id));
      return { ok: true };
    }),

  addImage: protectedProcedure
    .input(z.object({ id: z.string().uuid(), blobId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      // One transaction ties the position computation to the insert and the
      // version bump. The recipe row is locked (FOR UPDATE) first, so two
      // concurrent addImage calls serialize per recipe: both would otherwise
      // read the same MAX(position) and insert duplicate positions (there is
      // no unique constraint on recipe_images (recipe_id, position)), and the
      // version bumps would collapse into one.
      const image = await ctx.db.transaction(async (tx) => {
        const [recipe] = await tx
          .select()
          .from(recipes)
          .where(eq(recipes.id, input.id))
          .for("update")
          .limit(1);
        if (recipe === undefined) {
          throw new AppError("NOT_FOUND", "recipe not found");
        }

        const [positionRow] = await tx
          .select({ max: sql<number>`coalesce(max(${recipeImages.position}), -1)` })
          .from(recipeImages)
          .where(eq(recipeImages.recipeId, input.id));
        const nextPosition = (positionRow?.max ?? -1) + 1;

        const [image] = await tx
          .insert(recipeImages)
          .values({ recipeId: input.id, blobId: input.blobId, position: nextPosition })
          .returning();
        if (image === undefined) throw new Error("recipes.addImage: no row");

        // Content changed: the editor's stale detection must see it. The
        // lock guarantees this bump is the next one in sequence.
        await tx
          .update(recipes)
          .set({ version: recipe.version + 1, updatedAt: new Date() })
          .where(eq(recipes.id, input.id));
        return image;
      });
      return { ok: true, image };
    }),

  removeImage: protectedProcedure
    .input(z.object({ recipeImageId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const [image] = await ctx.db
        .select()
        .from(recipeImages)
        .where(eq(recipeImages.id, input.recipeImageId))
        .limit(1);
      if (image === undefined) {
        throw new AppError("NOT_FOUND", "image not found");
      }
      const stored = await requireRecipe(ctx, image.recipeId);
      // Clear the main-image pointer BEFORE deleting: the FK from
      // recipes.main_image_id -> recipe_images has no onDelete, so deleting
      // a still-referenced image violates it.
      await ctx.db
        .update(recipes)
        .set({
          ...(stored.mainImageId === image.id ? { mainImageId: null } : {}),
          version: stored.version + 1,
          updatedAt: new Date(),
        })
        .where(eq(recipes.id, image.recipeId));
      await ctx.db.delete(recipeImages).where(eq(recipeImages.id, image.id));
      return { ok: true };
    }),
});
