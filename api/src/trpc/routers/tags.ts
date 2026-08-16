import { and, asc, desc, eq, ilike, ne, sql } from "drizzle-orm";
import { z } from "zod";

import { recipeTags, tags } from "../../db/schema/index.js";
import { AppError } from "../../errors.js";
import { normaliseTagName } from "../../domain/tags/normalise.js";
import { adminProcedure, protectedProcedure, t } from "../init.js";

/**
 * Tags router (breadcrumb-raz.17, TECH_DESIGN T5): instance-wide tag list /
 * rename / delete. Tag creation stays in recipe writes, where resolveTags()
 * normalises and deduplicates it — this router only lists and maintains.
 *
 * - list: usageCount per tag (LEFT JOIN recipe_tags + COUNT), sorted by
 *   usageCount desc by default (name/id tiebreak for a stable keyset).
 * - rename: normalises with the SAME fold creation uses; a collision with
 *   an existing tag's normalised_name is a CONFLICT — never an auto-merge
 *   (merging is a Phase 2 deliberate action, DESIGN §11 "Tag hygiene").
 * - delete: admin-only; recipe_tags cascade (schema FK onDelete).
 */

// The count is a GROUP BY aggregate over the LEFT JOIN, not a correlated
// subquery: a subquery form would be evaluated once per row in SELECT,
// ORDER BY and up to three times in the cursor predicate — a full tags scan
// with several count(*) subqueries per row on the keystroke path.
const usageCountExpr = sql<number>`count(${sql.raw(`"recipe_tags"."tag_id"`)})::int`;

// ---------------------------------------------------------------------------
// Cursor: opaque base64url(JSON), keyset on (usage_count DESC, name ASC,
// id ASC). Tag names carry arbitrary text (spaces, "_", unicode), so the
// "<ts>_<id>" string cursor used elsewhere would be ambiguous — JSON is
// self-delimiting.
//
// Volatility: usage counts are live — a recipe save/delete between page
// fetches can move a tag across the cursor boundary and repeat or skip a
// row. Inherent to usage-sorted pagination (the sort the issue spec
// mandates); the name/id tiebreaks keep EQUAL-usage pages stable.
// ---------------------------------------------------------------------------

function encodeCursor(usageCount: number, name: string, id: string): string {
  return Buffer.from(
    JSON.stringify({ u: usageCount, n: name, id }),
    "utf8",
  ).toString("base64url");
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function decodeCursor(cursor: string): {
  usageCount: number;
  name: string;
  id: string;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    throw new AppError("VALIDATION", "invalid cursor");
  }
  const c = parsed as {
    u?: unknown;
    n?: unknown;
    id?: unknown;
  };
  if (
    typeof c.u !== "number" ||
    !Number.isInteger(c.u) ||
    c.u < 0 ||
    typeof c.n !== "string" ||
    c.n.length > 100 ||
    typeof c.id !== "string" ||
    !UUID_RE.test(c.id)
  ) {
    throw new AppError("VALIDATION", "invalid cursor");
  }
  return { usageCount: c.u, name: c.n, id: c.id };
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

export const tagsRouter = t.router({
  /** All tags with usage counts — the editor autocomplete today, the tag
   * management screen in Phase 2. Sorted by usage desc by default; `q`
   * narrows on name. */
  list: protectedProcedure
    .input(
      z.object({
        q: z.string().trim().max(100).optional(),
        cursor: z.string().optional(),
        limit: z.number().int().min(1).max(100).default(40),
      }),
    )
    .query(async ({ ctx, input }) => {
      const conditions = [];
      if (input.q !== undefined && input.q !== "") {
        conditions.push(ilike(tags.name, `%${escapeLike(input.q)}%`));
      }

      const having = [];
      if (input.cursor !== undefined) {
        const c = decodeCursor(input.cursor);
        having.push(sql`(
          ${usageCountExpr} < ${c.usageCount}
          or (${usageCountExpr} = ${c.usageCount} and ${tags.name} > ${c.name})
          or (${usageCountExpr} = ${c.usageCount} and ${tags.name} = ${c.name} and ${tags.id} > ${c.id})
        )`);
      }

      const rows = await ctx.db
        .select({
          id: tags.id,
          name: tags.name,
          usageCount: usageCountExpr,
        })
        .from(tags)
        .leftJoin(recipeTags, eq(recipeTags.tagId, tags.id))
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .groupBy(tags.id, tags.name)
        .having(having.length > 0 ? and(...having) : undefined)
        .orderBy(desc(usageCountExpr), asc(tags.name), asc(tags.id))
        .limit(input.limit + 1);

      const hasMore = rows.length > input.limit;
      const page = hasMore ? rows.slice(0, input.limit) : rows;
      const last = page[page.length - 1];
      return {
        items: page,
        nextCursor:
          hasMore && last !== undefined
            ? encodeCursor(last.usageCount, last.name, last.id)
            : null,
      };
    }),

  /** Rename with the creation-time fold. A collision with an existing tag
   * is a CONFLICT and writes nothing (no auto-merge — Phase 2). */
  rename: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        name: z.string().trim().min(1).max(100),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const [tag] = await ctx.db
        .select({
          id: tags.id,
          name: tags.name,
          normalisedName: tags.normalisedName,
        })
        .from(tags)
        .where(eq(tags.id, input.id))
        .limit(1);
      if (tag === undefined) {
        throw new AppError("NOT_FOUND", "tag not found");
      }
      const normalised = normaliseTagName(input.name);
      if (normalised === "") {
        throw new AppError(
          "VALIDATION",
          "tag name is empty after normalisation",
        );
      }

      // Pre-check the collision so the CONFLICT is deterministic (no failed
      // statement — the harness's single-connection pool cannot survive
      // one). The unique-constraint catch below remains for the concurrent
      // rename race, backstopped by the tags_normalised_name_unique index.
      if (normalised !== tag.normalisedName) {
        const [other] = await ctx.db
          .select({ id: tags.id })
          .from(tags)
          .where(and(eq(tags.normalisedName, normalised), ne(tags.id, tag.id)))
          .limit(1);
        if (other !== undefined) {
          throw new AppError(
            "CONFLICT",
            `a tag named "${input.name}" already exists`,
          );
        }
      }

      try {
        const [updated] = await ctx.db
          .update(tags)
          .set({ name: input.name, normalisedName: normalised })
          .where(eq(tags.id, tag.id))
          .returning({ id: tags.id, name: tags.name });
        if (updated === undefined) {
          throw new AppError("NOT_FOUND", "tag not found");
        }
        return { tag: updated };
      } catch (err) {
        if (isUniqueViolation(err)) {
          throw new AppError(
            "CONFLICT",
            `a tag named "${input.name}" already exists`,
          );
        }
        throw err;
      }
    }),

  /** Admin-only hard delete; recipe_tags rows cascade (schema FK). */
  delete: adminProcedure
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const [tag] = await ctx.db
        .select({ id: tags.id })
        .from(tags)
        .where(eq(tags.id, input.id))
        .limit(1);
      if (tag === undefined) {
        throw new AppError("NOT_FOUND", "tag not found");
      }
      await ctx.db.delete(tags).where(eq(tags.id, input.id));
      return { ok: true };
    }),
});
