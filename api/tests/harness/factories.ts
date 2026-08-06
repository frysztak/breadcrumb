import { randomUUID } from "node:crypto";

import type { NodePgDatabase } from "drizzle-orm/node-postgres";

import { hashPassword } from "../../src/domain/auth/passwords.js";
import * as schema from "../../src/db/schema/index.js";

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
}

export async function makeUser(
  db: NodePgDatabase,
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
      ...(options.disabledAt !== undefined
        ? { disabledAt: options.disabledAt }
        : {}),
    })
    .returning();
  if (user === undefined) throw new Error("makeUser: insert returned no row");
  return user;
}

export async function makeFood(
  db: NodePgDatabase,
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
  db: NodePgDatabase,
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

/** Creates a session row for a user; returns the plaintext token once. */
export async function makeSession(
  db: NodePgDatabase,
  userId: string,
): Promise<MadeSession> {
  const { createSession } = await import("../../src/domain/auth/sessions.js");
  return createSession(userId);
}
