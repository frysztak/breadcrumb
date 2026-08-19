import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import { fastifyTRPCPlugin } from "@trpc/server/adapters/fastify";

import * as schema from "../../src/db/schema/index.js";
import { useRollback, useTestDb, type Db } from "../harness/db.js";

/**
 * breadcrumb-raz.10 acceptance, API-token surface (trpc/routers/tokens.ts +
 * the Authorization-bearer resolution in domain/auth/identity.ts).
 *
 * Caller-level (harness caller):
 *  - create returns the plaintext token EXACTLY ONCE, in the bcp_ format
 *  - list returns row metadata only — the token is never in it
 *  - the DB stores only a SHA-256 hash, never the token
 *  - revoke removes the row; a foreign token id is NOT_FOUND
 *
 * HTTP-level (real Fastify + tRPC, like auth.test.ts):
 *  - a capture-scoped token authenticates a tRPC call via the
 *    Authorization header (acceptance)
 *  - the same token keeps working repeatedly (throttled last_used_at)
 *  - disabling the owner immediately invalidates the token
 */

const COOKIE_NAME = "test_session";

useRollback();

type CallAs = (typeof import("../harness/caller.js"))["callAs"];

let db: Db;
let caller: ReturnType<CallAs>;
let callAs: CallAs;
let user: NonNullable<import("../../src/context.js").Context["user"]>;
let makeUser: (typeof import("../harness/factories.js"))["makeUser"];
let app: FastifyInstance;
let sha256Hex: (v: string) => string;

beforeAll(async () => {
  ({ db } = await useTestDb({ env: { SESSION_COOKIE_NAME: COOKIE_NAME } }));
  const { callAs: callAsFn } = await import("../harness/caller.js");
  callAs = callAsFn;
  const factories = await import("../harness/factories.js");
  ({ makeUser } = factories);
  const identity = await import("../../src/domain/auth/identity.js");
  sha256Hex = identity.sha256Hex;

  user = await makeUser(db, { email: "token-owner@example.com" });
  caller = callAs(user, db);

  // The HTTP wire (bearer resolution goes through createContext, so the
  // tRPC caller cannot exercise it).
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
  json(): unknown;
}

async function bearerMe(
  token: string,
  diagnostic = false,
): Promise<InjectResponse> {
  const input = diagnostic
    ? `?input=${encodeURIComponent(JSON.stringify({ diagnostic: true }))}`
    : "";
  const res = (await app.inject({
    method: "GET",
    url: `/trpc/auth.me${input}`,
    headers: { authorization: `Bearer ${token}` },
  })) as unknown as InjectResponse;
  return res;
}

describe("tokens (caller level)", () => {
  it("create returns the plaintext bcp_ token EXACTLY ONCE; the DB stores only a hash", async () => {
    const created = await caller.tokens.create({ name: "extension" });
    expect(created.token).toMatch(/^bcp_[A-Za-z0-9_-]{43}$/);
    expect(created.scope).toBe("capture");

    // The stored row holds the hash, never the token.
    const rows = await db
      .select()
      .from(schema.apiTokens)
      .where(eq(schema.apiTokens.id, created.id));
    expect(rows[0]!.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(rows[0]!.tokenHash).toBe(sha256Hex(created.token));
    expect(JSON.stringify(rows[0])).not.toContain(created.token);
  });

  it("list returns row metadata only — the token never appears", async () => {
    const created = await caller.tokens.create({ name: "cli" });
    const { items } = await caller.tokens.list();
    expect(items.map((t) => t.id)).toContain(created.id);
    for (const item of items) {
      expect(item).not.toHaveProperty("token");
      expect(item).not.toHaveProperty("tokenHash");
    }
    expect(JSON.stringify(items)).not.toContain(created.token);
  });

  it("revoke removes the row; a foreign or unknown token id is NOT_FOUND", async () => {
    const created = await caller.tokens.create({ name: "to-revoke" });
    await caller.tokens.revoke({ id: created.id });
    const [row] = await db
      .select()
      .from(schema.apiTokens)
      .where(eq(schema.apiTokens.id, created.id));
    expect(row).toBeUndefined();

    await expect(
      caller.tokens.revoke({ id: "00000000-0000-4000-8000-000000000000" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("a user cannot revoke another user's token", async () => {
    const other = await makeUser(db, { email: "other-owner@example.com" });
    const otherCaller = callAs(other, db);
    const theirs = await otherCaller.tokens.create({ name: "theirs" });
    await expect(caller.tokens.revoke({ id: theirs.id })).rejects.toMatchObject(
      {
        code: "NOT_FOUND",
      },
    );
  });
});

describe("bearer auth over HTTP (acceptance)", () => {
  it("a capture-scoped token authenticates a tRPC call via the Authorization header", async () => {
    const { token } = await caller.tokens.create({ name: "http" });
    const res = await bearerMe(token);
    expect(res.statusCode).toBe(200);
    const data = res.json() as { result: { data: { email: string } | null } };
    expect(data.result.data?.email).toBe("token-owner@example.com");
  });

  it("the token keeps authenticating and last_used_at advances (throttled)", async () => {
    const { token, id } = await caller.tokens.create({ name: "repeat" });
    await bearerMe(token);
    await bearerMe(token);
    const res = await bearerMe(token);
    expect(res.statusCode).toBe(200);

    const [row] = await db
      .select({ lastUsedAt: schema.apiTokens.lastUsedAt })
      .from(schema.apiTokens)
      .where(eq(schema.apiTokens.id, id));
    expect(row!.lastUsedAt).not.toBeNull();
  });

  it("a garbage token is rejected; a disabled owner's token stops authenticating", async () => {
    const garbage = await bearerMe("bcp_not-a-real-token");
    expect(garbage.statusCode).toBe(200); // me() is public: returns null
    const nullBody = garbage.json() as { result: { data: null } };
    expect(nullBody.result.data).toBeNull();

    const garbageDiagnostic = await bearerMe("bcp_not-a-real-token", true);
    expect(garbageDiagnostic.statusCode).toBe(401);
    expect(
      (garbageDiagnostic.json() as { error: { data: { appCode: string } } })
        .error.data.appCode,
    ).toBe("UNAUTHORIZED");

    // Disabling the owner invalidates the token on the per-request path.
    const disabledUser = await makeUser(db, {
      email: "soon-disabled@example.com",
    });
    const { token } = await callAs(disabledUser, db).tokens.create({
      name: "doomed",
    });
    const before = await bearerMe(token);
    expect(
      (before.json() as { result: { data: { email: string } | null } }).result
        .data?.email,
    ).toBe("soon-disabled@example.com");

    await db
      .update(schema.users)
      .set({ disabledAt: new Date() })
      .where(eq(schema.users.id, disabledUser.id));

    const after = await bearerMe(token);
    expect(
      (after.json() as { result: { data: { email: string } | null } }).result
        .data,
    ).toBeNull();

    const afterDiagnostic = await bearerMe(token, true);
    expect(afterDiagnostic.statusCode).toBe(403);
    expect(
      (afterDiagnostic.json() as { error: { data: { appCode: string } } }).error
        .data.appCode,
    ).toBe("FORBIDDEN");
  });
});
