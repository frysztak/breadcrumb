import { randomBytes } from "node:crypto";

import cookie from "@fastify/cookie";
import { fastifyTRPCPlugin } from "@trpc/server/adapters/fastify";
import { eq } from "drizzle-orm";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import * as schema from "../../src/db/schema/index.js";
import { useRollback, useTestDb, type Db } from "../harness/db.js";

const COOKIE_NAME = "test_session";
const PASSWORD = "correct-horse-battery";

useRollback();

let db: Db;
let app: FastifyInstance;
let hashPassword: (password: string) => Promise<string>;
let sha256Hex: (value: string) => string;

beforeAll(async () => {
  ({ db } = await useTestDb({ env: { SESSION_COOKIE_NAME: COOKIE_NAME } }));
  ({ hashPassword } = await import("../../src/domain/auth/passwords.js"));
  ({ sha256Hex } = await import("../../src/domain/auth/sessions.js"));
  const { appRouter } = await import("../../src/trpc/router.js");
  const { createContext } = await import("../../src/context.js");
  app = Fastify();
  await app.register(cookie);
  await app.register(fastifyTRPCPlugin, {
    prefix: "/trpc",
    trpcOptions: { router: appRouter, createContext },
  });
}, 180_000);

afterAll(() => app.close());

interface Response {
  statusCode: number;
  body: string;
  headers: Record<string, unknown>;
  json(): unknown;
}
interface ErrorBody {
  error: { message: string; data: { code: string; appCode?: string } };
}
interface OkBody<T> {
  result: { data: T };
}

async function trpc(
  path: string,
  body: unknown,
  cookieHeader?: string,
  method: "POST" | "GET" = "POST",
  extraHeaders: Record<string, string> = {},
) {
  return (await app.inject({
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
  })) as unknown as Response;
}

const me = (cookieHeader?: string) =>
  trpc("auth.me", undefined, cookieHeader, "GET");
const errorOf = (response: Response) => (response.json() as ErrorBody).error;

function sessionCookie(response: Response): string | null {
  const header = response.headers["set-cookie"];
  const values = Array.isArray(header)
    ? header
    : header === undefined
      ? []
      : [header];
  const cookieValue = values.find((value) =>
    value.startsWith(`${COOKIE_NAME}=`),
  );
  return cookieValue?.split(";")[0] ?? null;
}

async function insertUser(email: string, password: string) {
  const [user] = await db
    .insert(schema.users)
    .values({
      email,
      passwordHash: await hashPassword(password),
      displayName: email.split("@")[0],
    })
    .returning();
  return user;
}

async function oidcOnlySession(email: string): Promise<string> {
  const [user] = await db
    .insert(schema.users)
    .values({
      email,
      passwordHash: null,
      displayName: email.split("@")[0],
      oidcIssuer: "https://auth.example.test",
      oidcSubject: `subject-${email}`,
    })
    .returning();
  const token = randomBytes(32).toString("base64url");
  await db.insert(schema.sessions).values({
    userId: user!.id,
    tokenHash: sha256Hex(token),
    expiresAt: new Date(Date.now() + 86_400_000),
  });
  return `${COOKIE_NAME}=${token}`;
}

async function login(email: string, password: string) {
  const response = await trpc("auth.login", { email, password });
  return { response, cookie: sessionCookie(response) };
}

describe("auth over HTTP", () => {
  it("round-trips login/me anonymously and authenticated without exposing credentials", async () => {
    await insertUser("alice@example.com", PASSWORD);
    const { response, cookie: session } = await login(
      "ALICE@example.com ",
      PASSWORD,
    );
    expect(response.statusCode).toBe(200);
    expect(
      (response.json() as OkBody<{ email: string }>).result.data,
    ).toMatchObject({
      email: "alice@example.com",
      displayName: "alice",
    });
    expect(session).toMatch(/^test_session=[A-Za-z0-9_-]{43}$/);
    const setCookie = String(response.headers["set-cookie"]);
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).toContain("Path=/");

    const token = session!.split("=")[1]!;
    const [stored] = await db.select().from(schema.sessions);
    expect(stored.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(stored)).not.toContain(token);

    const authenticated = await me(session!);
    expect(
      (authenticated.json() as OkBody<{ email: string }>).result.data.email,
    ).toBe("alice@example.com");
    expect((await me()).json()).toEqual({ result: { data: null } });
    for (const payload of [response.json(), authenticated.json()]) {
      expect(JSON.stringify(payload)).not.toContain("passwordHash");
      expect(JSON.stringify(payload)).not.toContain(PASSWORD);
    }
  });

  it("makes wrong-password and unknown-email failures indistinguishable", async () => {
    await insertUser("uniform@example.com", PASSWORD);
    const wrong = await login("uniform@example.com", "wrong-password-1");
    const unknown = await login("ghost@example.com", PASSWORD);
    expect(errorOf(wrong.response)).toMatchObject({
      message: "invalid email or password",
      data: { appCode: "UNAUTHORIZED" },
    });
    expect(errorOf(unknown.response)).toEqual(errorOf(wrong.response));

    const started = performance.now();
    await login("second-ghost@example.com", PASSWORD);
    expect(performance.now() - started).toBeGreaterThan(5);
  });

  it("enforces the shared login failure budget", async () => {
    await insertUser("ratelimit@example.com", PASSWORD);
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const { response } = await login(
        "ratelimit@example.com",
        "wrong-password-1",
      );
      expect(errorOf(response).message).toBe("invalid email or password");
    }
    const blocked = await login("ratelimit@example.com", PASSWORD);
    expect(errorOf(blocked.response).data).toMatchObject({
      code: "TOO_MANY_REQUESTS",
      appCode: "RATE_LIMITED",
    });
  });

  it("logout revokes the server session and browser cookie", async () => {
    await insertUser("logout@example.com", PASSWORD);
    const { cookie: session } = await login("logout@example.com", PASSWORD);
    const response = await trpc("auth.logout", {}, session!);
    expect((response.json() as OkBody<{ ok: boolean }>).result.data).toEqual({
      ok: true,
    });
    expect(String(response.headers["set-cookie"])).toContain("Max-Age=0");
    expect((await me(session!)).json()).toEqual({ result: { data: null } });
    expect(await db.select().from(schema.sessions)).toEqual([]);
  });

  it("password rotation keeps only the current cookie session", async () => {
    await insertUser("carol@example.com", PASSWORD);
    const current = await login("carol@example.com", PASSWORD);
    const parallel = await login("carol@example.com", PASSWORD);
    const changed = await trpc(
      "auth.changePassword",
      { currentPassword: PASSWORD, newPassword: "new-password-123" },
      current.cookie!,
    );
    expect((changed.json() as OkBody<{ ok: boolean }>).result.data.ok).toBe(
      true,
    );
    expect((await me(current.cookie!)).statusCode).toBe(200);
    expect((await me(parallel.cookie!)).json()).toEqual({
      result: { data: null },
    });
    expect(
      errorOf((await login("carol@example.com", PASSWORD)).response).message,
    ).toBe("invalid email or password");
    expect(
      (await login("carol@example.com", "new-password-123")).cookie,
    ).not.toBeNull();
  });

  it("password rotation through an API token revokes every cookie session", async () => {
    const user = await insertUser("token-change@example.com", PASSWORD);
    const { cookie: session } = await login(
      "token-change@example.com",
      PASSWORD,
    );
    const apiToken = randomBytes(32).toString("base64url");
    await db.insert(schema.apiTokens).values({
      userId: user.id,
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
    expect((changed.json() as OkBody<{ ok: boolean }>).result.data.ok).toBe(
      true,
    );
    expect(
      await db
        .select()
        .from(schema.sessions)
        .where(eq(schema.sessions.userId, user.id)),
    ).toEqual([]);
    expect((await me(session!)).json()).toEqual({ result: { data: null } });
  });

  it("rejects an invalid current password and an invalid replacement", async () => {
    await insertUser("validation@example.com", PASSWORD);
    const { cookie: session } = await login("validation@example.com", PASSWORD);
    const wrong = await trpc(
      "auth.changePassword",
      { currentPassword: "not-it", newPassword: "whatever-12345" },
      session!,
    );
    expect(errorOf(wrong)).toMatchObject({
      message: "current password is incorrect",
      data: { appCode: "UNAUTHORIZED" },
    });
    const short = await trpc(
      "auth.changePassword",
      { currentPassword: PASSWORD, newPassword: "short" },
      session!,
    );
    expect(errorOf(short).data.code).toBe("BAD_REQUEST");
  });

  it("explains that OIDC-only accounts cannot change a local password", async () => {
    const session = await oidcOnlySession("oidc-only@example.com");

    const response = await trpc(
      "auth.changePassword",
      { currentPassword: "not-applicable", newPassword: "new-password-123" },
      session,
    );

    expect(errorOf(response)).toMatchObject({
      message: "password changes are unavailable for OIDC-only accounts",
      data: { code: "FORBIDDEN", appCode: "FORBIDDEN" },
    });
  });

  it("persists a supported UI language and rejects unsupported catalogues", async () => {
    await insertUser("language@example.com", PASSWORD);
    const { cookie: session } = await login("language@example.com", PASSWORD);
    const changed = await trpc(
      "auth.setUiLanguage",
      { language: "pl" },
      session!,
    );
    expect(
      (changed.json() as OkBody<{ uiLanguage: string }>).result.data.uiLanguage,
    ).toBe("pl");
    expect(
      ((await me(session!)).json() as OkBody<{ uiLanguage: string }>).result
        .data.uiLanguage,
    ).toBe("pl");
    const unsupported = await trpc(
      "auth.setUiLanguage",
      { language: "de" },
      session!,
    );
    expect(errorOf(unsupported).data.code).toBe("BAD_REQUEST");
  });

  it("persists the sticky translate default for the share target", async () => {
    await insertUser("translate@example.com", PASSWORD);
    const { cookie: session } = await login("translate@example.com", PASSWORD);
    // Default ON (DESIGN §3).
    expect(
      ((await me(session!)).json() as OkBody<{ defaultTranslate: boolean }>)
        .result.data.defaultTranslate,
    ).toBe(true);
    const changed = await trpc(
      "auth.setDefaultTranslate",
      { translate: false },
      session!,
    );
    expect(
      (changed.json() as OkBody<{ defaultTranslate: boolean }>).result.data
        .defaultTranslate,
    ).toBe(false);
    expect(
      ((await me(session!)).json() as OkBody<{ defaultTranslate: boolean }>)
        .result.data.defaultTranslate,
    ).toBe(false);
    const invalid = await trpc(
      "auth.setDefaultTranslate",
      { translate: "no" },
      session!,
    );
    expect(errorOf(invalid).data.code).toBe("BAD_REQUEST");
  });
});
