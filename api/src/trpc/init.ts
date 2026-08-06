import {
  initTRPC,
  TRPCError,
  type TRPCDefaultErrorShape,
  type TRPCErrorFormatter,
} from "@trpc/server";

import type { Context } from "../context.js";
import { AppError, appCodeOf, toTRPCError, type AppCode } from "../errors.js";

type ErrorShapeWithAppCode = TRPCDefaultErrorShape & {
  data: TRPCDefaultErrorShape["data"] & { appCode?: AppCode };
};

/**
 * Single tRPC instance for the whole API (TECH_DESIGN T5). The errorFormatter
 * copies AppError.appCode into error.data.appCode so clients narrow on a typed
 * code instead of a message string (see errors.ts). Exported separately for
 * unit tests.
 */
export const appErrorFormatter: TRPCErrorFormatter<
  Context,
  ErrorShapeWithAppCode
> = ({ error, shape }) => {
  const appCode = appCodeOf(error.cause);
  if (appCode === undefined) return shape;
  return { ...shape, data: { ...shape.data, appCode } };
};

export const t = initTRPC.context<Context>().create({
  errorFormatter: appErrorFormatter,
});

// Maps AppError -> the typed TRPCError code BEFORE tRPC's own unknown-error
// handling wraps it as INTERNAL_SERVER_ERROR (which would otherwise surface
// every domain error as HTTP 500 instead of 429/412/409/...). Applied to the
// base procedure, so every procedure inherits it. tRPC v11 middleware
// resolves with a Result monad — a resolver throw surfaces as
// { ok: false, error } with the error ALREADY converted to a TRPCError; the
// original AppError survives as its `cause`, which is what we remap from.
const mapAppErrors = t.middleware(async ({ next }) => {
  const result = await next();
  if (result.ok) return result;
  const cause = result.error.cause;
  if (cause instanceof AppError) throw toTRPCError(cause);
  return result;
});

export const publicProcedure = t.procedure.use(mapAppErrors);

/** Requires a signed-in user (cookie session or API token). Inherits
 * mapAppErrors from publicProcedure so domain errors in protected resolvers
 * keep their typed appCode instead of becoming INTERNAL_SERVER_ERROR. */
export const protectedProcedure = publicProcedure.use(({ ctx, next }) => {
  if (ctx.user === null) {
    throw new TRPCError({
      code: "UNAUTHORIZED",
      message: "sign in required",
      cause: new AppError("UNAUTHORIZED", "sign in required"),
    });
  }
  return next({ ctx: { ...ctx, user: ctx.user } });
});

/** Requires an admin (first-run bootstrap admin, T10). */
export const adminProcedure = protectedProcedure.use(({ ctx, next }) => {
  if (ctx.user.role !== "admin") {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "admin role required",
      cause: new AppError("FORBIDDEN", "admin role required"),
    });
  }
  return next({ ctx });
});
