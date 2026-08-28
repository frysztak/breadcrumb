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

const context = (role?: "user" | "admin"): Context => ({
  db: undefined as never,
  user:
    role === undefined
      ? null
      : {
          id: "11111111-1111-4111-8111-111111111111",
          email: "u@example.com",
          passwordHash: "x",
          oidcIssuer: null,
          oidcSubject: null,
          displayName: "U",
          uiLanguage: "en",
          defaultTranslate: true,
          unitPref: "metric",
          role,
          disabledAt: null,
          createdAt: new Date(),
        },
  session: null,
  requestId: "test",
  req: undefined as never,
  res: undefined as never,
});

describe("tRPC boundary contracts", () => {
  it("maps application failures while preserving unexpected causes", async () => {
    const router = t.router({
      missing: publicProcedure.query(() => {
        throw new AppError("NOT_FOUND", "missing");
      }),
      duplicate: publicProcedure.query(() => {
        throw new AppError("DUPLICATE_SOURCE", "duplicate");
      }),
      unexpected: publicProcedure.query(() => {
        throw new Error("boom");
      }),
    });
    const caller = router.createCaller(context());
    await expect(caller.missing()).rejects.toMatchObject({
      code: "NOT_FOUND",
      cause: expect.objectContaining({ appCode: "NOT_FOUND" }),
    });
    await expect(caller.duplicate()).rejects.toMatchObject({
      code: "CONFLICT",
    });
    const unexpected = await caller
      .unexpected()
      .catch((error: unknown) => error);
    expect(unexpected).toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect((unexpected as Error).cause).toBeInstanceOf(Error);
  });

  it("enforces signed-in and admin procedure roles", async () => {
    const router = t.router({
      protected: protectedProcedure.query(() => "protected"),
      admin: adminProcedure.query(() => "admin"),
    });
    await expect(
      router.createCaller(context()).protected(),
    ).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    await expect(
      router.createCaller(context("user")).protected(),
    ).resolves.toBe("protected");
    await expect(
      router.createCaller(context("user")).admin(),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(router.createCaller(context()).admin()).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    await expect(router.createCaller(context("admin")).admin()).resolves.toBe(
      "admin",
    );
  });

  it("adds an appCode only for application errors", () => {
    const shape: TRPCDefaultErrorShape = {
      message: "missing",
      code: -32004,
      data: { code: "NOT_FOUND", httpStatus: 404, path: "x.y" },
    };
    const format = (error: TRPCError) =>
      appErrorFormatter({
        error,
        type: "query",
        path: "x.y",
        input: undefined,
        ctx: undefined,
        shape,
      });
    expect(
      format(
        new TRPCError({
          code: "NOT_FOUND",
          cause: new AppError("NOT_FOUND", "missing"),
        }),
      ).data.appCode,
    ).toBe("NOT_FOUND");
    expect(format(new TRPCError({ code: "PARSE_ERROR" }))).toEqual(shape);
  });

  it("normalizes AppError, TRPCError, and unknown failures", () => {
    const application = new AppError("DUPLICATE_SOURCE", "duplicate");
    expect(toTRPCError(application)).toMatchObject({
      code: "CONFLICT",
      cause: application,
    });
    const existing = new TRPCError({ code: "TIMEOUT" });
    expect(toTRPCError(existing)).toBe(existing);
    expect(toTRPCError(new Error("boom")).code).toBe("INTERNAL_SERVER_ERROR");
  });
});
