import { asc, ilike } from "drizzle-orm";
import { z } from "zod";

import { tags } from "../../db/schema/index.js";
import { protectedProcedure, t } from "../init.js";

/** Existing-tag autocomplete for recipe and review editors. Tag creation stays
 * in recipe writes, where resolveTags() normalises and deduplicates it. */
export const tagsRouter = t.router({
  list: protectedProcedure
    .input(
      z.object({
        q: z.string().trim().max(100).optional(),
        limit: z.number().int().min(1).max(50).default(12),
      }),
    )
    .query(async ({ ctx, input }) => {
      const query = input.q?.replace(/[\\%_]/g, "\\$&");
      const rows = await ctx.db
        .select({ id: tags.id, name: tags.name })
        .from(tags)
        .where(
          query === undefined || query === ""
            ? undefined
            : ilike(tags.name, `%${query}%`),
        )
        .orderBy(asc(tags.name))
        .limit(input.limit);
      return { items: rows };
    }),
});
