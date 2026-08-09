import { randomUUID } from "node:crypto";

import { config } from "../../src/config.js";
import { hashPassword } from "../../src/domain/auth/passwords.js";
import * as schema from "../../src/db/schema/index.js";
import type { Db } from "./db.js";

/**
 * Test data factories (raz.27 #1). All inserts go through the harness db
 * (inside the per-test transaction when useRollback() is active).
 *
 * Default passwordHash is a precomputed Argon2id hash of "test-password-123"
 * so user creation costs one INSERT, not one ~60ms argon2 run. Pass
 * `password` when a test needs real credential verification.
 */
export const TEST_PASSWORD = "test-password-123";
export const TEST_PASSWORD_HASH =
  "$argon2id$v=19$m=19456,t=2,p=1$kQWV8v9RkJX5dr66ZqK4lw$XRIOSZuZWAzlH52ojxC+a1dbTEu7X3vI0KzNSqw0STQ";

const hashCache = new Map<string, Promise<string>>();
function hashFor(password: string): Promise<string> {
  let cached = hashCache.get(password);
  if (cached === undefined) {
    cached = hashPassword(password);
    hashCache.set(password, cached);
  }
  return cached;
}

export interface MakeUserOptions {
  email?: string;
  displayName?: string;
  /** When set, stores a real Argon2id hash of this password (login-capable). */
  password?: string;
  passwordHash?: string;
  disabledAt?: Date | null;
  /** ISO 639-1 UI language (foods.create defaults to it — raz.21). */
  uiLanguage?: string;
  /** admin for adminProcedure coverage (raz.22 merge). Defaults to "user". */
  role?: "admin" | "user";
}

export async function makeUser(
  db: Db,
  options: MakeUserOptions = {},
): Promise<schema.User> {
  const [user] = await db
    .insert(schema.users)
    .values({
      email: options.email ?? `user-${randomUUID()}@example.com`,
      displayName: options.displayName ?? "Test User",
      passwordHash:
        options.passwordHash ??
        (options.password !== undefined
          ? await hashFor(options.password)
          : TEST_PASSWORD_HASH),
      ...(options.uiLanguage !== undefined
        ? { uiLanguage: options.uiLanguage }
        : {}),
      ...(options.role !== undefined ? { role: options.role } : {}),
      ...(options.disabledAt !== undefined
        ? { disabledAt: options.disabledAt }
        : {}),
    })
    .returning();
  if (user === undefined) throw new Error("makeUser: insert returned no row");
  return user;
}

export async function makeFood(
  db: Db,
  overrides: Partial<typeof schema.foods.$inferInsert> = {},
) {
  const [food] = await db
    .insert(schema.foods)
    .values({
      canonicalKey: `food-${randomUUID()}`,
      language: "en",
      displayName: "Test Food",
      ...overrides,
    })
    .returning();
  if (food === undefined) throw new Error("makeFood: insert returned no row");
  return food;
}

export async function makeRecipe(
  db: Db,
  overrides: Partial<typeof schema.recipes.$inferInsert> = {},
) {
  const [recipe] = await db
    .insert(schema.recipes)
    .values({
      title: "Test Recipe",
      ...overrides,
    })
    .returning();
  if (recipe === undefined) {
    throw new Error("makeRecipe: insert returned no row");
  }
  return recipe;
}

export interface MadeSession {
  token: string;
  tokenHash: string;
}

/**
 * Creates a session row for a user through the GIVEN db handle; returns the
 * plaintext token once. Inserts directly (not via createSession) so a caller
 * passing a transaction or second handle does not silently write through the
 * module-level db singleton instead (review finding).
 */
export async function makeSession(
  db: Db,
  userId: string,
): Promise<MadeSession> {
  const { randomBytes } = await import("node:crypto");
  const { sha256Hex } = await import("../../src/domain/auth/sessions.js");
  const token = randomBytes(32).toString("base64url");
  const tokenHash = sha256Hex(token);
  await db.insert(schema.sessions).values({
    tokenHash,
    userId,
    expiresAt: new Date(Date.now() + config.SESSION_TTL_DAYS * 86_400_000),
  });
  return { token, tokenHash };
}
