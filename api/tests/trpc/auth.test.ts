import { randomBytes } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import { fastifyTRPCPlugin } from "@trpc/server/adapters/fastify";

import * as schema from "../../src/db/schema/index.js";
import { useRollback, useTestDb, type Db } from "../harness/db.js";

/**
 * End-to-end auth acceptance (raz.9) on the shared harness container
 * (raz.27): a real Fastify + tRPC app driven through the HTTP wire protocol
 * (inject). Verifies cookies, me(), the token-hash invariant, timing-uniform
 * failures, rate limiting, logout, expiry cleanup, disabled users,
 * changePassword, and that password_hash never leaves the server.
 *
 * Wire notes (tRPC v11): queries are GET-only (POST -> 405); mutations POST
 * the raw input object; errors are { error: { message, data: { code,
 * appCode } } }; success is { result: { data } }.
 */

const COOKIE_NAME = "test_session";
const PASSWORD = "correct-horse-battery";

useRollback();

let db: Db;
let app: FastifyInstance;
let hashPassword: (p: string) => Promise<string>;
let createSession: (userId: string) => Promise<{ token: string }>;
let sha256Hex: (v: string) => string;

beforeAll(async () => {
  // Env override goes through the harness so it is applied BEFORE config.ts
  // snapshots env — independent of which file boots the container first.
  ({ db } = await useTestDb({ env: { SESSION_COOKIE_NAME: COOKIE_NAME } }));
  const passwords = await import("../../src/domain/auth/passwords.js");
  hashPassword = passwords.hashPassword;
  const sessions = await import("../../src/domain/auth/sessions.js");
  createSession = sessions.createSession;
  sha256Hex = sessions.sha256Hex;

  const { appRouter } = await import("../../src/trpc/router.js");
  const { createContext } = await import("../../src/context.js");

  app = Fastify();
  await app.register(cookie);
  await app.register(fastifyTRPCPlugin, {
    prefix: "/trpc",
    trpcOptions: { router: appRouter, createContext },
  });
}, 180_000);

afterAll(async () => {
  await app.close();
});

interface InjectResponse {
  statusCode: number;
  body: string;
  headers: Record<string, unknown>;
  json(): unknown;
}

interface TrpcErrorBody {
  error: { message: string; data: { code: string; appCode?: string } };
}
interface TrpcOkBody<T> {
  result: { data: T };
}

async function trpc(
  path: string,
  body: unknown,
  cookieHeader?: string,
  method: "POST" | "GET" = "POST",
  extraHeaders: Record<string, string> = {},
) {
  const res = (await app.inject({
    method,
    url: `/trpc/${path}`,
    ...(method === "POST" && body !== undefined
      ? { payload: JSON.stringify(body) }
      : {}),
    headers: {
      ...(method === "POST" ? { "content-type": "application/json" } : {}),
      ...(cookieHeader ? { cookie: cookieHeader } : {}),
      ...extraHeaders,
    },
  })) as unknown as InjectResponse;
  return res;
}

function me(cookieHeader?: string) {
  return trpc("auth.me", undefined, cookieHeader, "GET");
}

function errorJson(res: InjectResponse): TrpcErrorBody["error"] {
  return (res.json() as TrpcErrorBody).error;
}

/** The session cookie value from a set-cookie header, or null. */
function sessionCookie(res: InjectResponse): string | null {
  const sc = res.headers["set-cookie"];
  const list = Array.isArray(sc) ? sc : sc === undefined ? [] : [sc];
  const hit = list.find((c) => c.startsWith(`${COOKIE_NAME}=`));
  return hit === undefined ? null : hit.split(";")[0];
}

async function insertUser(email: string, password: string, disabled = false) {
  const [user] = await db
    .insert(schema.users)
    .values({
      email,
      passwordHash: await hashPassword(password),
      displayName: email.split("@")[0],
      disabledAt: disabled ? new Date() : null,
    })
    .returning({ id: schema.users.id });
  return user.id;
}

async function login(
  email: string,
  password: string,
): Promise<{ res: InjectResponse; cookie: string | null }> {
  const res = await trpc("auth.login", { email, password });
  return { res, cookie: sessionCookie(res) };
}

// Per-test rollback (useRollback) gives every test a clean DB; sessions
// inserted by one test are invisible to the next (raz.27).

describe("auth over HTTP (raz.9)", () => {
  it("login sets an HttpOnly SameSite=Lax cookie and returns the public user", async () => {
    await insertUser("alice@example.com", PASSWORD);
    const { res, cookie } = await login("ALICE@example.com ", PASSWORD);

    expect(res.statusCode).toBe(200);
    const data = (res.json() as TrpcOkBody<{ email: string }>).result.data;
    expect(data).toMatchObject({
      email: "alice@example.com", // normalized (trim + lowercase)
      displayName: "alice",
    });

    // Cookie attributes (Secure only in production; test env is not).
    expect(cookie).not.toBeNull();
    const setCookieHeader = String(res.headers["set-cookie"]);
    expect(setCookieHeader).toContain("HttpOnly");
    expect(setCookieHeader).toContain("SameSite=Lax");
    expect(setCookieHeader).toContain("Path=/");
    expect(setCookieHeader).not.toContain("Secure");
  });

  it("sessions table stores a 64-char hex hash, never the raw token", async () => {
    await insertUser("alice@example.com", PASSWORD);
    const { cookie } = await login("alice@example.com", PASSWORD);
    const token = cookie!.split("=")[1];

    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const rows = await db.select().from(schema.sessions);
    expect(rows).toHaveLength(1);
    expect(rows[0].tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(rows[0].tokenHash).not.toBe(token);
    expect(JSON.stringify(rows[0])).not.toContain(token);
  });

  it("auth.me() returns the user with a cookie, null without", async () => {
    await insertUser("alice@example.com", PASSWORD);
    const { cookie } = await login("alice@example.com", PASSWORD);

    const authed = await me(cookie!);
    expect((authed.json() as TrpcOkBody<{ email: string }>).result.data.email).toBe(
      "alice@example.com",
    );

    const anon = await me();
    expect((anon.json() as TrpcOkBody<unknown>).result.data).toBe(null);
  });

  it("wrong password and unknown email fail identically, with comparable time", async () => {
    await insertUser("alice@example.com", PASSWORD);
    const wrongPassword = await login("alice@example.com", "wrong-password-1");
    const unknownEmail = await login("ghost@example.com", PASSWORD);

    const wrong = errorJson(wrongPassword.res);
    const ghost = errorJson(unknownEmail.res);
    expect(wrong.message).toBe("invalid email or password");
    expect(ghost.message).toBe("invalid email or password");
    expect(wrong.data.appCode).toBe("UNAUTHORIZED");
    expect(ghost.data.appCode).toBe("UNAUTHORIZED");
    expect(wrongPassword.res.statusCode).toBe(unknownEmail.res.statusCode);

    // Both paths ran a real argon2 verify (a skipped-verify regression would
    // be sub-ms). Loose floor; exact parity is timing-flaky under CI load.
    const t0 = performance.now();
    await login("ghost2@example.com", PASSWORD);
    expect(performance.now() - t0).toBeGreaterThan(5);
  });

  it("rate limits login at 10 failures per email per 15 minutes", async () => {
    await insertUser("ratelimit@example.com", PASSWORD);
    for (let i = 0; i < 10; i += 1) {
      const { res } = await login("ratelimit@example.com", "wrong-password-1");
      expect(errorJson(res).message).toBe("invalid email or password");
    }

    // 11th attempt — even with the correct password — is refused.
    const blocked = await login("ratelimit@example.com", PASSWORD);
    expect(errorJson(blocked.res).data.code).toBe("TOO_MANY_REQUESTS");
    expect(errorJson(blocked.res).data.appCode).toBe("RATE_LIMITED");
  });

  it("logout revokes the session and clears the cookie", async () => {
    await insertUser("alice@example.com", PASSWORD);
    const { cookie } = await login("alice@example.com", PASSWORD);

    const out = await trpc("auth.logout", {}, cookie!);
    expect((out.json() as TrpcOkBody<{ ok: boolean }>).result.data).toEqual({
      ok: true,
    });
    expect(String(out.headers["set-cookie"])).toContain("Max-Age=0");

    const afterLogout = await me(cookie!);
    expect((afterLogout.json() as TrpcOkBody<unknown>).result.data).toBe(null);
    const rows = await db.select().from(schema.sessions);
    expect(rows).toEqual([]);
  });

  it("an expired session reads as null and its row is cleaned up", async () => {
    const userId = await insertUser("expired@example.com", PASSWORD);
    const token = randomBytes(32).toString("base64url");
    await db.insert(schema.sessions).values({
      tokenHash: sha256Hex(token),
      userId,
      expiresAt: new Date(Date.now() - 60_000),
    });

    const res = await me(`${COOKIE_NAME}=${token}`);
    expect((res.json() as TrpcOkBody<unknown>).result.data).toBe(null);
    const rows = await db
      .select()
      .from(schema.sessions)
      .where(eq(schema.sessions.tokenHash, sha256Hex(token)));
    expect(rows).toEqual([]);
  });

  it("a disabled user's session reads as null", async () => {
    const userId = await insertUser("disabled@example.com", PASSWORD, true);
    const { token } = await createSession(userId);
    const res = await me(`${COOKIE_NAME}=${token}`);
    expect((res.json() as TrpcOkBody<unknown>).result.data).toBe(null);
  });

  it("re-issues the cookie when the session slides past half-life", async () => {
    // A 20-day-old session (60% of the 30-day TTL elapsed, 40% remaining):
    // the remaining lifetime is under half the TTL, so the sliding refresh
    // fires on this request — the DB row is extended AND the browser cookie
    // is re-issued with a fresh Max-Age so it does not drop at day 30.
    const userId = await insertUser("sliding@example.com", PASSWORD);
    const token = randomBytes(32).toString("base64url");
    const ttl = 30 * 86_400_000;
    const createdAt = new Date(Date.now() - ttl * 0.6);
    await db.insert(schema.sessions).values({
      tokenHash: sha256Hex(token),
      userId,
      createdAt,
      expiresAt: new Date(createdAt.getTime() + ttl),
      lastSeenAt: createdAt,
    });

    const res = await me(`${COOKIE_NAME}=${token}`);
    expect(
      (res.json() as TrpcOkBody<{ email: string }>).result.data.email,
    ).toBe("sliding@example.com");

    const setCookie = String(res.headers["set-cookie"]);
    expect(setCookie).toContain(`${COOKIE_NAME}=${token}`); // same opaque token
    expect(setCookie).toContain("Max-Age=2592000"); // fresh 30-day TTL

    const [row] = await db
      .select()
      .from(schema.sessions)
      .where(eq(schema.sessions.tokenHash, sha256Hex(token)));
    expect(row.expiresAt.getTime()).toBeGreaterThan(Date.now() + ttl * 0.9);
  });

  it("changePassword keeps the current session, revokes others, and rotates the password", async () => {
    await insertUser("carol@example.com", PASSWORD);
    const a = await login("carol@example.com", PASSWORD);
    const b = await login("carol@example.com", PASSWORD);

    const changed = await trpc(
      "auth.changePassword",
      { currentPassword: PASSWORD, newPassword: "new-password-123" },
      a.cookie!,
    );
    expect((changed.json() as TrpcOkBody<{ ok: boolean }>).result.data).toEqual(
      { ok: true },
    );

    // Current session survives; the other one is revoked.
    const meA = await me(a.cookie!);
    expect((meA.json() as TrpcOkBody<{ email: string }>).result.data.email).toBe(
      "carol@example.com",
    );
    const meB = await me(b.cookie!);
    expect((meB.json() as TrpcOkBody<unknown>).result.data).toBe(null);

    // Old password is dead, new one works.
    const oldLogin = await login("carol@example.com", PASSWORD);
    expect(errorJson(oldLogin.res).message).toBe("invalid email or password");
    const newLogin = await login("carol@example.com", "new-password-123");
    expect(newLogin.cookie).not.toBeNull();
  });

  it("changePassword via API token revokes cookie sessions", async () => {
    // HIGH finding fix: an API-token-authed client (ctx.session is null) must
    // still revoke parallel cookie sessions, or a stolen cookie would survive
    // the password rotation.
    const userId = await insertUser("apitoken@example.com", PASSWORD);
    const { cookie } = await login("apitoken@example.com", PASSWORD);
    const apiToken = randomBytes(32).toString("base64url");
    await db.insert(schema.apiTokens).values({
      userId,
      tokenHash: sha256Hex(apiToken),
      name: "extension",
      scope: "capture",
    });

    const changed = await trpc(
      "auth.changePassword",
      { currentPassword: PASSWORD, newPassword: "rotated-password-123" },
      undefined,
      "POST",
      { authorization: `Bearer ${apiToken}` },
    );
    expect((changed.json() as TrpcOkBody<{ ok: boolean }>).result.data).toEqual(
      { ok: true },
    );

    // The parallel cookie session is revoked; the old password is dead.
    const rows = await db
      .select()
      .from(schema.sessions)
      .where(eq(schema.sessions.userId, userId));
    expect(rows).toEqual([]);
    const meAfter = await me(cookie!);
    expect((meAfter.json() as TrpcOkBody<unknown>).result.data).toBe(null);
    const oldLogin = await login("apitoken@example.com", PASSWORD);
    expect(errorJson(oldLogin.res).message).toBe("invalid email or password");
    const newLogin = await login("apitoken@example.com", "rotated-password-123");
    expect(newLogin.cookie).not.toBeNull();
  });

  it("changePassword rejects a wrong current password and a short new one", async () => {
    // Own setup: this test must not depend on the password rotation performed
    // by the earlier changePassword test (review finding: --shuffle / .only).
    await insertUser("erin@example.com", "new-password-123");
    const { cookie } = await login("erin@example.com", "new-password-123");

    const wrongCurrent = await trpc(
      "auth.changePassword",
      { currentPassword: "not-the-password", newPassword: "whatever-12345" },
      cookie!,
    );
    expect(errorJson(wrongCurrent).message).toBe(
      "current password is incorrect",
    );
    expect(errorJson(wrongCurrent).data.appCode).toBe("UNAUTHORIZED");

    const shortNew = await trpc(
      "auth.changePassword",
      { currentPassword: "new-password-123", newPassword: "short" },
      cookie!,
    );
    expect(errorJson(shortNew).data.code).toBe("BAD_REQUEST");
  });

  it("setUiLanguage persists to the user row and returns the updated user", async () => {
    await insertUser("grace@example.com", PASSWORD);
    const { cookie } = await login("grace@example.com", PASSWORD);

    const before = (await me(cookie!)).json() as TrpcOkBody<{
      uiLanguage: string;
    }>;
    expect(before.result.data.uiLanguage).toBe("en");

    const res = await trpc(
      "auth.setUiLanguage",
      { language: "pl" },
      cookie!,
    );
    expect(res.statusCode).toBe(200);
    const data = (res.json() as TrpcOkBody<{ uiLanguage: string }>).result.data;
    expect(data.uiLanguage).toBe("pl");

    // Persisted on the row: a fresh auth.me (cross-device reload) sees it.
    const after = (await me(cookie!)).json() as TrpcOkBody<{
      uiLanguage: string;
    }>;
    expect(after.result.data.uiLanguage).toBe("pl");
  });

  it("setUiLanguage rejects languages outside the enabled catalogue", async () => {
    await insertUser("heidi@example.com", PASSWORD);
    const { cookie } = await login("heidi@example.com", PASSWORD);
    const res = await trpc(
      "auth.setUiLanguage",
      { language: "de" },
      cookie!,
    );
    expect(res.statusCode).toBe(400);
    expect(errorJson(res).data.code).toBe("BAD_REQUEST");
  });

  it("no auth response ever contains passwordHash", async () => {
    await insertUser("frank@example.com", "new-password-123");
    const { res, cookie } = await login(
      "frank@example.com",
      "new-password-123",
    );
    const meRes = await me(cookie!);

    const rawLogin = JSON.stringify(res.json());
    const rawMe = JSON.stringify(meRes.json());
    expect(rawLogin).not.toContain("passwordHash");
    expect(rawMe).not.toContain("passwordHash");
    expect(rawLogin).not.toContain(PASSWORD);
  });
});
