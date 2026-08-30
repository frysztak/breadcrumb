import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { Context } from "../../src/context.js";
import type { User } from "../../src/db/schema/index.js";

/**
 * OIDC-only instances (PASSWORD_LOGIN_ENABLED=false). No DB harness here on
 * purpose: every path under test is refused before a query is issued, and
 * config.ts snapshots process.env at module load, so the env is stubbed
 * before the router is imported.
 */
const OIDC_ONLY_ENV: Record<string, string> = {
  PASSWORD_LOGIN_ENABLED: "false",
  OIDC_ISSUER: "https://auth.example.test",
  OIDC_CLIENT_ID: "breadcrumb",
  OIDC_CLIENT_SECRET: "client-secret",
  OIDC_REDIRECT_URL: "https://app.example.test/auth/oidc/callback",
  OIDC_PROVIDER_NAME: "authelia",
};

let authRouter: (typeof import("../../src/trpc/routers/auth.js"))["authRouter"];

beforeAll(async () => {
  for (const [key, value] of Object.entries(OIDC_ONLY_ENV)) {
    vi.stubEnv(key, value);
  }
  vi.resetModules();
  ({ authRouter } = await import("../../src/trpc/routers/auth.js"));
});

afterAll(() => vi.unstubAllEnvs());

const context = (user: User | null = null) =>
  ({
    user,
    session: null,
    req: { ip: "203.0.113.10" },
    res: {},
  }) as unknown as Context;

describe("OIDC-only instance", () => {
  it("advertises password login as disabled", async () => {
    await expect(
      authRouter.createCaller(context()).oidcConfig(),
    ).resolves.toEqual({
      enabled: true,
      providerName: "authelia",
      passwordLoginEnabled: false,
    });
  });

  it("refuses a password login even when posted directly", async () => {
    await expect(
      authRouter.createCaller(context()).login({
        email: "alice@example.com",
        password: "correct-horse-battery",
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("refuses a password change", async () => {
    const user = { id: "user-1", passwordHash: "argon2-hash" } as User;
    await expect(
      authRouter.createCaller(context(user)).changePassword({
        currentPassword: "correct-horse-battery",
        newPassword: "battery-horse-staple",
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("config guard", () => {
  it("refuses to boot with passwords off and no provider configured", async () => {
    vi.stubEnv("PASSWORD_LOGIN_ENABLED", "false");
    for (const key of Object.keys(OIDC_ONLY_ENV)) {
      if (key !== "PASSWORD_LOGIN_ENABLED") vi.stubEnv(key, undefined);
    }
    vi.resetModules();

    await expect(import("../../src/config.js")).rejects.toThrow(
      /no sign-in method would remain/,
    );
  });
});
