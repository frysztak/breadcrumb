import cookie from "@fastify/cookie";
import { eq } from "drizzle-orm";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import * as schema from "../../src/db/schema/index.js";
import type {
  OidcAuthorizationRequest,
  OidcClient,
  OidcIdentity,
} from "../../src/domain/auth/oidc.js";
import { useRollback, useTestDb, type Db } from "../harness/db.js";

const SESSION_COOKIE = "test_session";
const CALLBACK_COOKIE_PREFIX = "breadcrumb_oidc_callback_";

useRollback();

let db: Db;
let app: FastifyInstance;
const authorizationRequests: OidcAuthorizationRequest[] = [];
const exchangeRequests: Array<{
  callbackUrl: URL;
  request: OidcAuthorizationRequest;
}> = [];

const identities: Record<string, OidcIdentity> = {
  first: {
    issuer: "https://auth.example.test",
    subject: "first-subject",
    email: "first@example.com",
    emailVerified: true,
    displayName: "First User",
  },
  second: {
    issuer: "https://auth.example.test",
    subject: "second-subject",
    email: "second@example.com",
    emailVerified: true,
    displayName: "Second User",
  },
  existing: {
    issuer: "https://auth.example.test",
    subject: "existing-subject",
    email: "existing@example.com",
    emailVerified: true,
    displayName: "Updated by IdP",
  },
  disabled: {
    issuer: "https://auth.example.test",
    subject: "disabled-subject",
    email: "disabled@example.com",
    emailVerified: true,
    displayName: "Disabled User",
  },
  unverified: {
    issuer: "https://auth.example.test",
    subject: "unverified-subject",
    email: "unverified@example.com",
    emailVerified: false,
    displayName: "Unverified User",
  },
};

const oidcClient: OidcClient = {
  async authorizationUrl(request) {
    authorizationRequests.push(request);
    const url = new URL("https://auth.example.test/authorize");
    url.searchParams.set("state", request.state);
    url.searchParams.set("nonce", request.nonce);
    return url.href;
  },
  async exchange(callbackUrl, request) {
    exchangeRequests.push({ callbackUrl, request });
    const code = callbackUrl.searchParams.get("code");
    const identity = code === null ? undefined : identities[code];
    if (identity === undefined) throw new Error("unknown authorization code");
    return identity;
  },
};

beforeAll(async () => {
  ({ db } = await useTestDb({
    env: {
      SESSION_COOKIE_NAME: SESSION_COOKIE,
      OIDC_ISSUER: "https://auth.example.test",
      OIDC_CLIENT_ID: "breadcrumb",
      OIDC_CLIENT_SECRET: "test-client-secret",
      OIDC_REDIRECT_URL:
        "https://breadcrumb.example.test/breadcrumb/auth/oidc/callback",
      OIDC_PROVIDER_NAME: "authelia",
    },
  }));
  const { oidcRoutes } = await import("../../src/http/oidc.js");

  app = Fastify();
  await app.register(cookie);
  await app.register(oidcRoutes, { client: oidcClient });
}, 180_000);

afterAll(() => app.close());

beforeEach(() => {
  authorizationRequests.length = 0;
  exchangeRequests.length = 0;
});

function cookieValue(header: unknown, name: string): string | null {
  const values = Array.isArray(header)
    ? header
    : header === undefined
      ? []
      : [header];
  const value = values.find(
    (item): item is string =>
      typeof item === "string" && item.startsWith(`${name}=`),
  );
  return value?.split(";")[0] ?? null;
}

function callbackCookieValue(header: unknown): string | null {
  const values = Array.isArray(header)
    ? header
    : header === undefined
      ? []
      : [header];
  const value = values.find(
    (item): item is string =>
      typeof item === "string" && item.startsWith(CALLBACK_COOKIE_PREFIX),
  );
  return value?.split(";")[0] ?? null;
}

async function startLogin() {
  const response = await app.inject({
    method: "GET",
    url: "/auth/oidc/login",
  });
  expect(response.statusCode).toBe(302);

  const location = new URL(String(response.headers.location));
  const state = location.searchParams.get("state");
  const callbackCookie = callbackCookieValue(response.headers["set-cookie"]);
  expect(state).not.toBeNull();
  expect(callbackCookie).not.toBeNull();
  expect(String(response.headers["set-cookie"])).toContain(
    "Path=/breadcrumb/auth/oidc/callback",
  );
  return { state: state!, callbackCookie: callbackCookie! };
}

async function completeLogin(
  code: string,
  state: string,
  cookieHeader: string,
) {
  return app.inject({
    method: "GET",
    url: `/auth/oidc/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`,
    headers: { cookie: cookieHeader },
  });
}

describe("OIDC browser login", () => {
  it("creates an OIDC-only admin for the first successful instance login", async () => {
    const started = await startLogin();
    const response = await completeLogin(
      "first",
      started.state,
      started.callbackCookie,
    );

    expect(response.statusCode).toBe(303);
    expect(response.headers.location).toBe("/library");
    expect(authorizationRequests).toHaveLength(1);
    expect(exchangeRequests).toHaveLength(1);
    expect(exchangeRequests[0]!.request).toEqual(authorizationRequests[0]);
    expect(exchangeRequests[0]!.callbackUrl.href).toContain(
      "https://breadcrumb.example.test/breadcrumb/auth/oidc/callback",
    );

    const [user] = await db
      .select()
      .from(schema.users)
      .where(eq(schema.users.email, "first@example.com"));
    expect(user).toMatchObject({
      role: "admin",
      passwordHash: null,
      oidcIssuer: "https://auth.example.test",
      oidcSubject: "first-subject",
    });
    expect(
      await db
        .select()
        .from(schema.sessions)
        .where(eq(schema.sessions.userId, user!.id)),
    ).toHaveLength(1);
    expect(cookieValue(response.headers["set-cookie"], SESSION_COOKIE)).toMatch(
      /^test_session=[A-Za-z0-9_-]{43}$/,
    );
    expect(String(response.headers["set-cookie"])).toContain("Max-Age=0");
  });

  it("makes later OIDC users regular users and reuses their subject mapping", async () => {
    const first = await startLogin();
    await completeLogin("first", first.state, first.callbackCookie);

    const second = await startLogin();
    await completeLogin("second", second.state, second.callbackCookie);

    const repeat = await startLogin();
    await completeLogin("second", repeat.state, repeat.callbackCookie);

    const rows = await db
      .select()
      .from(schema.users)
      .where(eq(schema.users.oidcIssuer, "https://auth.example.test"));
    expect(rows).toHaveLength(2);
    expect(rows.find((user) => user.email === "first@example.com")?.role).toBe(
      "admin",
    );
    expect(rows.find((user) => user.email === "second@example.com")?.role).toBe(
      "user",
    );
  });

  it("keeps parallel OIDC login tabs independently valid", async () => {
    const first = await startLogin();
    const second = await startLogin();
    const browserCookies = `${first.callbackCookie}; ${second.callbackCookie}`;

    expect(first.callbackCookie.split("=")[0]).not.toBe(
      second.callbackCookie.split("=")[0],
    );
    expect(
      (await completeLogin("first", first.state, browserCookies)).statusCode,
    ).toBe(303);
    expect(
      (await completeLogin("second", second.state, browserCookies)).statusCode,
    ).toBe(303);
  });

  it("links a verified matching OIDC identity to an existing password account", async () => {
    const [existing] = await db
      .insert(schema.users)
      .values({
        email: "existing@example.com",
        passwordHash: "existing-password-hash",
        displayName: "Existing name",
      })
      .returning();

    const started = await startLogin();
    const response = await completeLogin(
      "existing",
      started.state,
      started.callbackCookie,
    );
    expect(response.statusCode).toBe(303);

    const [linked] = await db
      .select()
      .from(schema.users)
      .where(eq(schema.users.id, existing!.id));
    expect(linked).toMatchObject({
      passwordHash: "existing-password-hash",
      displayName: "Existing name",
      oidcIssuer: "https://auth.example.test",
      oidcSubject: "existing-subject",
    });
  });

  it("does not link an OIDC identity to a disabled local account", async () => {
    const [existing] = await db
      .insert(schema.users)
      .values({
        email: "disabled@example.com",
        passwordHash: "existing-password-hash",
        displayName: "Disabled name",
        disabledAt: new Date(),
      })
      .returning();

    const started = await startLogin();
    const response = await completeLogin(
      "disabled",
      started.state,
      started.callbackCookie,
    );
    expect(response).toMatchObject({
      statusCode: 303,
      headers: { location: "/login?oidc=error" },
    });

    const [unchanged] = await db
      .select()
      .from(schema.users)
      .where(eq(schema.users.id, existing!.id));
    expect(unchanged).toMatchObject({ oidcIssuer: null, oidcSubject: null });
  });

  it("does not link an unverified OIDC email to a local password account", async () => {
    const [existing] = await db
      .insert(schema.users)
      .values({
        email: "unverified@example.com",
        passwordHash: "existing-password-hash",
        displayName: "Existing name",
      })
      .returning();

    const started = await startLogin();
    const response = await completeLogin(
      "unverified",
      started.state,
      started.callbackCookie,
    );
    expect(response).toMatchObject({
      statusCode: 303,
      headers: { location: "/login?oidc=error" },
    });

    const [unchanged] = await db
      .select()
      .from(schema.users)
      .where(eq(schema.users.id, existing!.id));
    expect(unchanged).toMatchObject({ oidcIssuer: null, oidcSubject: null });
  });

  it("rejects a callback with a mismatched state before exchanging its code", async () => {
    const started = await startLogin();
    const response = await completeLogin(
      "first",
      "attacker-state",
      started.callbackCookie,
    );

    expect(response.statusCode).toBe(303);
    expect(response.headers.location).toBe("/login?oidc=error");
    expect(exchangeRequests).toEqual([]);
    expect(await db.select().from(schema.users)).toEqual([]);
    expect(String(response.headers["set-cookie"])).toContain("Max-Age=0");
  });
});
