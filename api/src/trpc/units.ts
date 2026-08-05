import { z } from "zod";
import { eq } from "drizzle-orm";

import { config } from "../config.js";
import { db } from "../db/client.js";
import { units } from "../db/schema/index.js";
import { publicProcedure, t } from "./init.js";

// Closed-set unit picker (UI_DESIGN §5.1): lists the seeded units for one
// language. breadcrumb-raz.8 mounts this router under /trpc.
export const unitsRouter = t.router({
  list: publicProcedure
    .input(z.object({ language: z.string().length(2).optional() }))
    .query(async ({ input }) => {
      const language = input.language ?? config.PRIMARY_LANGUAGE;
      const rows = await db
        .select()
        .from(units)
        .where(eq(units.language, language))
        .orderBy(units.code);
      return rows;
    }),
});
