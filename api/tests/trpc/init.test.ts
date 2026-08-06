import { TRPCError, type TRPCDefaultErrorShape } from "@trpc/server";
import { describe, expect, it } from "vitest";

import type { Context } from "../../src/context.js";
import { AppError, toTRPCError } from "../../src/errors.js";
import {
  adminProcedure,
  appErrorFormatter,
  protectedProcedure,
  publicProcedure,
  t,
} from "../../src/trpc/init.js";

// breadcrumb-raz.8 acceptance: protectedProcedure/adminProcedure guards and
// the AppError errorFormatter. No DB involved — the guard middleware only
// reads ctx.user, so the fake context supplies identity fields and nothing
// else.
function callerFor(overrides: Partial<Context>) {
  const base: Context = {
    db: undefined as never,
    user: null,
    session: null,
    requestId: "test-request",
    req: undefined as never,
    res: undefined as never,
  };
  const router = t.router({
    protected: protectedProcedure.query(() => "protected ok"),
    admin: adminProcedure.query(() => "admin ok"),
  });
  return router.createCaller({ ...base, ...overrides });
}

const userCtx = {
  user: {
    id: "11111111-1111-4111-8111-111111111111",
    email: "u@example.com",
    passwordHash: "x",
    displayName: "U",
    uiLanguage: "en",
    unitPref: "metric" as const,
    role: "user" as const,
    disabledAt: null,
    createdAt: new Date(),
  },
};
const adminCtx = {
  user: { ...userCtx.user, role: "admin" as const },
};

describe("AppError -> TRPCError mapping middleware", () => {
  it("maps an AppError thrown by a resolver to its typed code, not 500", async () => {
    const router = t.router({
      throws: publicProcedure.query(() => {
        throw new AppError("NOT_FOUND", "nope");
      }),
      conflict: publicProcedure.query(() => {
        throw new AppError("DUPLICATE_SOURCE", "dup");
      }),
    });
    const caller = router.createCaller({
      db: undefined as never,
      user: null,
      session: null,
      requestId: "test",
      req: undefined as never,
      res: undefined as never,
    });
    await expect(caller.throws()).rejects.toMatchObject({
      code: "NOT_FOUND",
      cause: expect.objectContaining({ appCode: "NOT_FOUND" }),
    });
    await expect(caller.conflict()).rejects.toMatchObject({
      code: "CONFLICT",
    });
  });

  it("keeps non-AppError throws as INTERNAL_SERVER_ERROR with the cause", async () => {
    const router = t.router({
      boom: publicProcedure.query(() => {
        throw new Error("boom");
      }),
    });
    const caller = router.createCaller({
      db: undefined as never,
      user: null,
      session: null,
      requestId: "test",
      req: undefined as never,
      res: undefined as never,
    });
    const err = await caller.boom().catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect((err as Error).cause).toBeInstanceOf(Error);
  });
});

describe("protectedProcedure", () => {
  it("throws UNAUTHORIZED without an identity", async () => {
    const caller = callerFor({ user: null });
    await expect(caller.protected()).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
  });

  it("runs with a signed-in user", async () => {
    const caller = callerFor(userCtx);
    await expect(caller.protected()).resolves.toBe("protected ok");
  });
});

describe("adminProcedure", () => {
  it("throws FORBIDDEN for a non-admin user", async () => {
    const caller = callerFor(userCtx);
    await expect(caller.admin()).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("runs for an admin", async () => {
    const caller = callerFor(adminCtx);
    await expect(caller.admin()).resolves.toBe("admin ok");
  });

  it("still throws UNAUTHORIZED (not FORBIDDEN) when signed out", async () => {
    const caller = callerFor({ user: null });
    await expect(caller.admin()).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
  });
});

describe("appErrorFormatter", () => {
  const baseShape: TRPCDefaultErrorShape = {
    message: "nope",
    code: -32004,
    data: { code: "NOT_FOUND", httpStatus: 404, path: "x.y" },
  };

  it("attaches appCode when the cause is an AppError", () => {
    const err = new TRPCError({
      code: "NOT_FOUND",
      message: "nope",
      cause: new AppError("NOT_FOUND", "nope"),
    });
    const out = appErrorFormatter({
      error: err,
      type: "query",
      path: "x.y",
      input: undefined,
      ctx: undefined,
      shape: baseShape,
    });
    expect(out.data.appCode).toBe("NOT_FOUND");
  });

  it("leaves the shape untouched for non-AppError causes", () => {
    const err = new TRPCError({ code: "PARSE_ERROR", message: "bad json" });
    const out = appErrorFormatter({
      error: err,
      type: "query",
      path: "x.y",
      input: undefined,
      ctx: undefined,
      shape: baseShape,
    });
    expect(out).toEqual(baseShape);
  });
});

describe("toTRPCError", () => {
  it("maps AppError to its TRPC code and keeps the cause", () => {
    const app = new AppError("DUPLICATE_SOURCE", "already have it");
    const out = toTRPCError(app);
    expect(out).toBeInstanceOf(TRPCError);
    expect(out.code).toBe("CONFLICT");
    expect(out.cause).toBe(app);
  });

  it("passes TRPCError through unchanged", () => {
    const original = new TRPCError({ code: "TIMEOUT", message: "slow" });
    expect(toTRPCError(original)).toBe(original);
  });

  it("wraps unknown errors as INTERNAL_SERVER_ERROR", () => {
    const out = toTRPCError(new Error("boom"));
    expect(out.code).toBe("INTERNAL_SERVER_ERROR");
  });
});
