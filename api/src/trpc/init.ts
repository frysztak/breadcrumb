// Minimal tRPC init for breadcrumb-raz.18 (units.list). breadcrumb-raz.8
// extends this file with the request context (db/user/session), the AppError
// errorFormatter, and protectedProcedure/adminProcedure — the router below
// deliberately uses only publicProcedure so it survives that refactor.
import { initTRPC } from "@trpc/server";

export const t = initTRPC.create();

export const publicProcedure = t.procedure;
