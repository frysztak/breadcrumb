import type { NodePgDatabase } from "drizzle-orm/node-postgres";

import type { Context } from "../../src/context.js";
import type { User } from "../../src/db/schema/index.js";
import { appRouter } from "../../src/trpc/router.js";

/**
 * In-process tRPC caller with a fabricated context (raz.27 #1 helper).
 * Fast path for "create a user, call a procedure" without HTTP round-trips.
 *
 * Procedures that read ctx.user/ctx.db work here; anything that touches
 * req/res (login cookie writes, uploads, blob serving) must go through the
 * real Fastify app instead — see tests/trpc/auth.test.ts.
 */
export function callAs(user: User | null, db: NodePgDatabase) {
  const ctx = {
    db,
    user,
    session: null,
    requestId: "harness",
    req: {} as Context["req"],
    res: {} as Context["res"],
  } satisfies Context;
  return appRouter.createCaller(ctx);
}
