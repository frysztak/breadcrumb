// foods router (breadcrumb-raz.21/raz.22): search / list / byId / create /
// update / delete / usage / merge / mergePreview. Consumer contract: UI_DESIGN §5.2 +
// screen 3e — the ingredient-row picker (search + inline create) and the
// food database screen (list, merge, raz.26). TECH_DESIGN T8 "Foods created
// by hand" + T15.5 decision (recorded in the issue notes): the default create
// path runs deterministic matching in-request and falls back to the
// food_canonicalise job; explicit UI creation opts out of that behavior.
// Search and list are DELIBERATELY separate procedures (T5: "one procedure
// serving both ends up bad at each").
// merge/mergePreview are admin-only (UI_DESIGN §9.3: merge has instance-wide
// blast radius) and wrap the shared domain transaction (domain/foods/merge.ts).
import { and, desc, eq, exists, ilike, ne, or, sql } from "drizzle-orm";
import { z } from "zod";

import { config } from "../../config.js";
import type { Context } from "../../context.js";
import type { Db } from "../../db/client.js";
import {
  foodAliases,
  foodNutrition,
  foodRedirects,
  foods,
  ingredientLines,
  recipes,
} from "../../db/schema/index.js";
import { AppError } from "../../errors.js";
import { matchFoodDeterministic } from "../../domain/foods/match.js";
import { mergeFood, mergePreviewFood } from "../../domain/foods/merge.js";
import { normalise } from "../../domain/foods/normalise.js";
import { foodCanonicaliseTask } from "../../jobs/tasks/food-canonicalise.js";
import { adminProcedure, protectedProcedure, t } from "../init.js";

// The projection every food read uses. canonical_key is a MATCH TARGET ONLY
// (T8) and is never sent to the client; embedding (1024 floats) would be a
// pointless transfer and a leak vector.
const foodColumns = {
  id: foods.id,
  displayName: foods.displayName,
  language: foods.language,
  dataState: foods.dataState,
  createdAt: foods.createdAt,
};

// Column refs inside the subquery are LITERAL, not ${col} interpolations:
// inside a raw sql template drizzle renders columns unqualified and the
// SELECT mapper maps foods.id to the output name "id" — which then resolves
// to ingredient_lines.id (it HAS an id column), making the count always 0.
// The cascade's alias subquery only works because food_aliases has no id
// column; don't rely on that luck here.
// Recipe count, not line count (raz.26 review): foods.usage dedupes
// recipes (a recipe referencing the food on TWO lines appears ONCE) and the
// drawer labels this number "Used in N recipes" — so a distinct recipe_id
// count is the only honest value for the same slot. The picker's
// "used N×" reads the same either way.
const usageCountExpr = sql<number>`(
  select count(distinct "ingredient_lines"."recipe_id")::int
  from ${ingredientLines}
  where "ingredient_lines"."food_id" = "foods"."id"
)`;

// The list's has-nutrition column (raz.26): the DB screen renders it now;
// Phase 3's nutrition editor is what makes it flip from false to true.
const hasNutritionExpr = sql<boolean>`exists (
  select 1 from ${foodNutrition}
  where ${foodNutrition.foodId} = ${foods.id}
)`;

const languageSchema = z
  .string()
  .regex(
    /^[a-z]{2}$/,
    "language must be an ISO 639-1 code (two lowercase letters)",
  );

// ---------------------------------------------------------------------------
// Cursor pagination (list, usage): opaque "<created-at-text>_<id>", keyset on
// (created_at, id) DESC. The timestamp side is the FULL-PRECISION text
// (created_at::text): the driver truncates timestamptz to milliseconds when
// parsing Dates, and a ms-truncated cursor would exclude every row sharing
// the cursor row's millisecond (all of them under the frozen-time harness) —
// probe caught page 2 coming back empty. id breaks remaining ties, so pages
// are stable and gapless.
// ---------------------------------------------------------------------------

function encodeCursor(createdAtText: string, id: string): string {
  return `${createdAtText}_${id}`;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function decodeCursor(cursor: string): { createdAtText: string; id: string } {
  const [ts, id, ...rest] = cursor.split("_");
  if (
    rest.length > 0 ||
    ts === undefined ||
    Number.isNaN(new Date(ts).getTime()) ||
    id === undefined ||
    !UUID_RE.test(id)
  ) {
    throw new AppError("VALIDATION", "invalid cursor");
  }
  return { createdAtText: ts, id };
}

function escapeLike(q: string): string {
  return q.replace(/[\\%_]/g, (m) => `\\${m}`);
}

function isUniqueViolation(err: unknown): boolean {
  const code =
    (err as { code?: unknown } | null | undefined)?.code ??
    (err as { cause?: { code?: unknown } } | null | undefined)?.cause?.code;
  return code === "23505";
}

export const foodsRouter = t.router({
  /** Ingredient-row picker (screen 3e). Runs at keystroke rate, so: NO
   * facets, NO vector step, NO language scope (the user may type across the
   * library; trigram is already cross-language-safe — the vector step is
   * where onion ~ cebula neighbours come from). Debounce is the client's
   * job. Search is by DISPLAY NAME only (UI_DESIGN §5.2) — aliases and
   * canonical keys are cascade MATCH TARGETS, not search surfaces; the
   * create path resolves them when the picker misses.
   *
   * Latency (benchmark, 5k foods, 3-char prefix): the WHERE is a single
   * INDEXABLE pg_trgm operator — immutable_unaccent(display_name) %> q —
   * backed by the expression GIN index (migration 0005). The reverse
   * direction (<% — a window of the QUERY matching the name) is NOT
   * index-supported by gin_trgm_ops, and OR-ing it in makes the planner
   * seq-scan regardless of the index (review finding raz.21 #2, verified
   * at 200k rows: `%>` alone → Bitmap Index Scan, `%> OR <%` → Parallel
   * Seq Scan). The multi-word query case the reverse direction covered is
   * mostly handled by normalise()'s prep-word stripping; a query with
   * extra words scores lower but still ranks. Returns the usage count per
   * row — the screen renders "used N×" without a second round-trip. */
  search: protectedProcedure
    .input(
      z.object({
        q: z.string().trim().min(1).max(120),
        limit: z.number().int().min(1).max(25).default(10),
      }),
    )
    .query(async ({ ctx, input }) => {
      const norm = normalise(input.q, ctx.user.uiLanguage);
      if (norm === "") return { items: [] };
      const rows = await ctx.db
        .select({
          id: foods.id,
          displayName: foods.displayName,
          language: foods.language,
          dataState: foods.dataState,
          usageCount: usageCountExpr,
        })
        .from(foods)
        .where(sql`immutable_unaccent(${foods.displayName}) %> ${norm}`)
        // Tie-break: prefix queries score exactly 1.0 for every match, and
        // without the name/id tie-break the picker list reshuffles between
        // keystrokes (plan-dependent row order — review finding raz.21 #8).
        .orderBy(
          sql`word_similarity(${norm}, immutable_unaccent(${foods.displayName})) desc, ${foods.displayName}, ${foods.id}`,
        )
        .limit(input.limit);
      return { items: rows };
    }),

  /** Food database screen (raz.26 consumes). Cursor-paginated and faceted:
   * data_state, has-nutrition, unused (no ingredient_lines reference), plus
   * a name filter. Stable keyset cursor — see encodeCursor. */
  list: protectedProcedure
    .input(
      z.object({
        q: z.string().trim().max(120).optional(),
        state: z.enum(["complete", "partial", "missing"]).optional(),
        hasNutrition: z.boolean().optional(),
        unused: z.boolean().optional(),
        cursor: z.string().optional(),
        limit: z.number().int().min(1).max(50).default(25),
      }),
    )
    .query(async ({ ctx, input }) => {
      const conditions: (ReturnType<typeof sql> | ReturnType<typeof eq>)[] = [];
      if (input.q !== undefined && input.q !== "") {
        const like = `%${escapeLike(input.q)}%`;
        conditions.push(
          or(ilike(foods.displayName, like), ilike(foods.canonicalKey, like))!,
        );
      }
      if (input.state !== undefined) {
        conditions.push(eq(foods.dataState, input.state));
      }
      if (input.hasNutrition !== undefined) {
        const has = sql`exists (
          select 1 from ${foodNutrition}
          where ${foodNutrition.foodId} = ${foods.id}
        )`;
        conditions.push(input.hasNutrition ? has : sql`not ${has}`);
      }
      if (input.unused !== undefined) {
        const used = sql`exists (
          select 1 from ${ingredientLines}
          where ${ingredientLines.foodId} = ${foods.id}
        )`;
        conditions.push(input.unused ? sql`not ${used}` : used);
      }
      if (input.cursor !== undefined) {
        const c = decodeCursor(input.cursor);
        conditions.push(
          sql`(${foods.createdAt}, ${foods.id}) < (${c.createdAtText}::timestamptz, ${c.id})`,
        );
      }

      const rows = await ctx.db
        .select({
          ...foodColumns,
          usageCount: usageCountExpr,
          hasNutrition: hasNutritionExpr,
          createdAtText: sql<string>`${foods.createdAt}::text`,
        })
        .from(foods)
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .orderBy(desc(foods.createdAt), desc(foods.id))
        .limit(input.limit + 1);
      const hasMore = rows.length > input.limit;
      const page = hasMore ? rows.slice(0, input.limit) : rows;
      const last = page[page.length - 1];
      return {
        items: page.map(
          ({
            id,
            displayName,
            language,
            dataState,
            createdAt,
            usageCount,
            hasNutrition,
          }) => ({
            id,
            displayName,
            language,
            dataState,
            createdAt,
            usageCount,
            hasNutrition,
          }),
        ),
        nextCursor:
          hasMore && last !== undefined
            ? encodeCursor(last.createdAtText, last.id)
            : null,
      };
    }),

  /** One food with its aliases (match targets, never rendered by the UI but
   * useful to the DB screen's merge preview), usage count and data_state. */
  byId: protectedProcedure
    .input(z.object({ id: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const [food] = await ctx.db
        .select(foodColumns)
        .from(foods)
        .where(eq(foods.id, input.id))
        .limit(1);
      if (food !== undefined) {
        return foodDetail(ctx, food);
      }
      // Stale id: food_canonicalise may have merged the provisional row
      // away AFTER create handed this id to the client (review finding
      // raz.21 #5). Follow the redirect to the winner so the client's
      // in-memory id keeps working.
      const [redirect] = await ctx.db
        .select({ mergedInto: foodRedirects.mergedInto })
        .from(foodRedirects)
        .where(eq(foodRedirects.foodId, input.id))
        .limit(1);
      if (redirect === undefined) {
        throw new AppError("NOT_FOUND", "food not found");
      }
      const [winner] = await ctx.db
        .select(foodColumns)
        .from(foods)
        .where(eq(foods.id, redirect.mergedInto))
        .limit(1);
      if (winner === undefined) {
        // Winner deleted too (cascade cleans its redirects): truly gone.
        throw new AppError("NOT_FOUND", "food not found");
      }
      return foodDetail(ctx, winner);
    }),

  /** Create a food from the picker. Manual UI actions pass forceCreate=true:
   * the explicit user decision bypasses fuzzy deduplication and the async
   * canonicalise/merge job. The default remains the older deduping path for
   * non-manual callers until those callers migrate. language defaults to the
   * caller's ui_language. */
  create: protectedProcedure
    .input(
      z.object({
        displayName: z.string().trim().min(1).max(120),
        language: languageSchema.optional(),
        forceCreate: z.boolean().default(false),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const language = input.language ?? ctx.user.uiLanguage;
      const norm = normalise(input.displayName, language);
      if (norm === "") {
        throw new AppError(
          "VALIDATION",
          "food name is empty after normalisation",
        );
      }
      if (input.forceCreate) {
        return createProvisional(ctx, input.displayName, language, norm, {
          canonicalise: false,
          rejectDuplicate: true,
        });
      }

      const match = await matchFoodDeterministic({
        rawFoodString: input.displayName,
        recipeLanguage: language,
        tx: ctx.db,
        // Budget attribution (review finding raz.21 #3): the vector layer
        // embeds in-request; without the userId the spend bypasses the
        // per-user daily budget and ai_usage.user_id is null.
        userId: ctx.user.id,
      });
      if (match.foodId !== null) {
        const [food] = await ctx.db
          .select(foodColumns)
          .from(foods)
          .where(eq(foods.id, match.foodId))
          .limit(1);
        if (food === undefined) {
          // Matched, then deleted before the read — treat as no match.
          return createProvisional(ctx, input.displayName, language, norm);
        }
        return { food, created: false };
      }
      return createProvisional(ctx, input.displayName, language, norm);
    }),

  /** Rename (nutrition/measures editing is Phase 3). Recomputes the key
   * deterministically and demotes the OLD key to an alias (source 'user')
   * so names that previously matched this food keep resolving — the same
   * pattern merge uses, minus the repoint. A key collision (the new name
   * canonicalises to another food's key) is a CONFLICT: merging is a
   * deliberate user action on the DB screen (raz.26), not a rename side
   * effect. */
  update: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        displayName: z.string().trim().min(1).max(120),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const [food] = await ctx.db
        .select({ ...foodColumns, canonicalKey: foods.canonicalKey })
        .from(foods)
        .where(eq(foods.id, input.id))
        .limit(1);
      if (food === undefined) {
        throw new AppError("NOT_FOUND", "food not found");
      }
      const newNorm = normalise(input.displayName, food.language);
      if (newNorm === "") {
        throw new AppError(
          "VALIDATION",
          "food name is empty after normalisation",
        );
      }
      // Pre-check the key collision so the CONFLICT is deterministic (no
      // failed statement — the harness's single-connection pool cannot
      // survive one). The unique-constraint catch below remains for the
      // concurrent-request race.
      if (newNorm !== food.canonicalKey) {
        const [collision] = await ctx.db
          .select({ id: foods.id })
          .from(foods)
          .where(
            and(
              eq(foods.canonicalKey, newNorm),
              eq(foods.language, food.language),
              ne(foods.id, food.id),
            ),
          )
          .limit(1);
        if (collision !== undefined) {
          throw new AppError(
            "CONFLICT",
            `a food named "${input.displayName}" already exists in this language`,
          );
        }
      }
      try {
        return await ctx.db.transaction(async (tx) => {
          if (newNorm !== food.canonicalKey) {
            await tx
              .insert(foodAliases)
              .values({
                foodId: food.id,
                name: food.canonicalKey,
                source: "user",
              })
              .onConflictDoNothing();
          }
          const [updated] = await tx
            .update(foods)
            .set({ displayName: input.displayName, canonicalKey: newNorm })
            .where(eq(foods.id, food.id))
            .returning(foodColumns);
          if (updated === undefined) {
            throw new AppError("NOT_FOUND", "food not found");
          }
          return { food: updated };
        });
      } catch (err) {
        if (isUniqueViolation(err)) {
          throw new AppError(
            "CONFLICT",
            `a food named "${input.displayName}" already exists in this language`,
          );
        }
        throw err;
      }
    }),

  /** Hard delete an unused food. Used foods must be merged instead so a
   * deletion never silently detaches ingredient lines. */
  delete: adminProcedure
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const [food] = await ctx.db
        .select({ id: foods.id })
        .from(foods)
        .where(eq(foods.id, input.id))
        .limit(1);
      if (food === undefined) {
        throw new AppError("NOT_FOUND", "food not found");
      }

      const [deleted] = await ctx.db
        .delete(foods)
        .where(
          and(
            eq(foods.id, input.id),
            sql`not exists (
              select 1 from ${ingredientLines}
              where ${ingredientLines.foodId} = ${foods.id}
            )`,
          ),
        )
        .returning({ id: foods.id });
      if (deleted === undefined) {
        throw new AppError(
          "CONFLICT",
          "cannot delete a food used in recipes; merge it instead",
        );
      }
      return { ok: true };
    }),

  /** Recipes referencing this food, cursor-paginated (same keyset as list).
   * The DB screen's "used N×" drill-down; count lives in byId/search. */
  usage: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        cursor: z.string().optional(),
        limit: z.number().int().min(1).max(50).default(25),
      }),
    )
    .query(async ({ ctx, input }) => {
      const [food] = await ctx.db
        .select({ id: foods.id })
        .from(foods)
        .where(eq(foods.id, input.id))
        .limit(1);
      if (food === undefined) {
        throw new AppError("NOT_FOUND", "food not found");
      }
      const conditions: ReturnType<typeof sql>[] = [];
      // EXISTS over ingredient_lines, not a JOIN: a recipe referencing the
      // food on TWO lines ("2 eggs" for the batter, "1 egg" for the wash)
      // must appear ONCE, and the limit+1 hasMore accounting must count
      // recipes, not lines (review finding raz.21 #1).
      conditions.push(
        exists(
          ctx.db
            .select({ one: sql`1` })
            .from(ingredientLines)
            .where(
              and(
                eq(ingredientLines.foodId, input.id),
                eq(ingredientLines.recipeId, recipes.id),
              ),
            ),
        ),
      );
      if (input.cursor !== undefined) {
        const c = decodeCursor(input.cursor);
        conditions.push(
          sql`(${recipes.createdAt}, ${recipes.id}) < (${c.createdAtText}::timestamptz, ${c.id})`,
        );
      }
      const rows = await ctx.db
        .select({
          id: recipes.id,
          title: recipes.title,
          language: recipes.language,
          state: recipes.state,
          createdAt: recipes.createdAt,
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
        items: page.map(({ id, title, language, state, createdAt }) => ({
          id,
          title,
          language,
          state,
          createdAt,
        })),
        nextCursor:
          hasMore && last !== undefined
            ? encodeCursor(last.createdAtText, last.id)
            : null,
      };
    }),

  /** Merge one food into another (T8, admin-only — UI_DESIGN §9.3: a wrong
   * food carries nutrition, so merge has instance-wide blast radius). One
   * transaction (raz.22): repoint every ingredient_line, keep the target's
   * display name, demote the loser's canonical key + display name + aliases
   * to rows on the target (source='merge'), tombstone the loser's id via
   * food_redirects, delete the loser. Returns the merged target with its new
   * alias set (step 7) so the DB screen can re-render without a second call.
   * Cross-language pairs and self-merges are rejected (VALIDATION); a loser
   * carrying nutrition/measures is refused until Phase 3 reconciles them. */
  merge: adminProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        intoFoodId: z.string().uuid(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      return ctx.db.transaction(async (tx) => {
        await mergeFood({ loserId: input.id, winnerId: input.intoFoodId, tx });
        const [merged] = await tx
          .select(foodColumns)
          .from(foods)
          .where(eq(foods.id, input.intoFoodId))
          .limit(1);
        if (merged === undefined) {
          throw new AppError("NOT_FOUND", "food not found");
        }
        return foodDetail({ db: tx }, merged);
      });
    }),

  /** Non-mutating preview of foods.merge (raz.22) for the DB screen's
   * confirm dialog (raz.26): what WOULD change — affected ingredient_lines
   * count and the alias rows to be created — plus both display names so the
   * dialog renders without extra round-trips. Runs the same preconditions as
   * merge (same-language, not self, no nutrition/measures on the loser), so
   * a preview can never describe a merge the real one would refuse. */
  mergePreview: adminProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        intoFoodId: z.string().uuid(),
      }),
    )
    .query(async ({ ctx, input }) => {
      // One read-only transaction (review finding raz.22 #3): the preview's
      // reads — the pair, the line count, both alias sets — must see a
      // single snapshot, or a concurrent merge/update could yield an
      // affectedLines/aliasesToCreate that never coexisted.
      const preview = await ctx.db.transaction(async (tx) =>
        mergePreviewFood({
          loserId: input.id,
          winnerId: input.intoFoodId,
          tx,
        }),
      );
      return {
        winner: {
          id: preview.winner.id,
          displayName: preview.winner.displayName,
          language: preview.winner.language,
        },
        loser: {
          id: preview.loser.id,
          displayName: preview.loser.displayName,
          language: preview.loser.language,
        },
        affectedLines: preview.affectedLines,
        aliasesToCreate: preview.aliasesToCreate,
      };
    }),
});

/** Insert a provisional row + enqueue canonicalisation, in ONE transaction
 * (the job row commits with its work — raz.12). Returns the existing food
 * when a concurrent create won the unique-key race (never mint a duplicate,
 * T8). */
/** The byId payload: one food + its aliases, usage count and data_state. */
async function foodDetail(
  ctx: { db: { select: Db["select"] } }, // db or a transaction handle — both quack alike
  food: {
    id: string;
    displayName: string;
    language: string;
    dataState: "complete" | "partial" | "missing";
    createdAt: Date;
  },
) {
  const [aliases, usageCount] = await Promise.all([
    ctx.db
      .select({ name: foodAliases.name })
      .from(foodAliases)
      .where(eq(foodAliases.foodId, food.id))
      .orderBy(foodAliases.name),
    // Distinct recipes, matching the usage list's dedupe (see usageCountExpr).
    ctx.db
      .select({
        count: sql<number>`count(distinct "ingredient_lines"."recipe_id")::int`,
      })
      .from(ingredientLines)
      .where(eq(ingredientLines.foodId, food.id)),
  ]);
  return {
    ...food,
    aliases: aliases.map((a) => a.name),
    usageCount: usageCount[0]?.count ?? 0,
  };
}

async function createProvisional(
  ctx: Pick<Context, "db"> & { user: NonNullable<Context["user"]> },
  displayName: string,
  language: string,
  norm: string,
  options: { canonicalise?: boolean; rejectDuplicate?: boolean } = {},
) {
  const canonicalise = options.canonicalise ?? true;
  if (options.rejectDuplicate) {
    const [existing] = await ctx.db
      .select({ id: foods.id })
      .from(foods)
      .where(and(eq(foods.canonicalKey, norm), eq(foods.language, language)))
      .limit(1);
    if (existing !== undefined) {
      throw new AppError(
        "CONFLICT",
        `a food named "${displayName}" already exists in this language`,
      );
    }
  }
  try {
    return await ctx.db.transaction(async (tx) => {
      const [inserted] = await tx
        .insert(foods)
        .values({
          displayName,
          language,
          canonicalKey: norm,
          dataState: canonicalise ? "partial" : "missing",
        })
        .returning(foodColumns);
      if (inserted === undefined) {
        throw new Error("food insert returned no row"); // unreachable
      }
      // Explicit manual creations own their display name and key; they must
      // not be merged away by the asynchronous canonicaliser.
      if (canonicalise && config.MODEL_CHEAP !== undefined) {
        await foodCanonicaliseTask.enqueue(
          tx,
          { foodId: inserted.id, userId: ctx.user.id },
          { jobKey: `food_canonicalise:${inserted.id}` },
        );
      }
      return { food: inserted, created: true };
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      if (options.rejectDuplicate) {
        throw new AppError(
          "CONFLICT",
          `a food named "${displayName}" already exists in this language`,
        );
      }
      // Race: another create inserted the same provisional key between our
      // deterministic check and our insert. Return their row, ours never
      // existed.
      const [existing] = await ctx.db
        .select(foodColumns)
        .from(foods)
        .where(and(eq(foods.canonicalKey, norm), eq(foods.language, language)))
        .limit(1);
      if (existing !== undefined) return { food: existing, created: false };
    }
    throw err;
  }
}
