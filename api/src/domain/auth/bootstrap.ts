import { count, eq } from "drizzle-orm";

import { config, hasOidc } from "../../config.js";
import { db } from "../../db/client.js";
import { users, type User } from "../../db/schema/index.js";
import { AppError } from "../../errors.js";
import { logger } from "../../logger.js";
import { hashPassword } from "./passwords.js";

/**
 * First-run bootstrap admin (breadcrumb-raz.10, TECH_DESIGN T10).
 *
 * ensureBootstrapAdmin() runs at API boot (main.ts): when the users table is
 * empty and BOOTSTRAP_ADMIN_EMAIL / BOOTSTRAP_ADMIN_PASSWORD are set, it
 * creates the instance's first admin. When the table is empty and the vars
 * are NOT set, it logs a LOUD warning telling the operator to run
 * `just create-admin` — unless OIDC is configured, in which case the first
 * successful OIDC login bootstraps the admin instead.
 *
 * Both env vars are required together (config.ts superRefine rejects a
 * half-set pair). Once ANY user exists the bootstrap is a no-op — the env
 * vars are a first-boot convenience, not an ongoing provisioning channel.
 *
 * createAdminUser() is the shared write path also used by the
 * `just create-admin` script: it rejects an existing email with CONFLICT so
 * the operator cannot silently demote an existing account.
 */

/** Creates a role=admin user. Throws CONFLICT when the email already exists. */
export async function createAdminUser(
  email: string,
  password: string,
): Promise<User> {
  const emailNorm = email.trim().toLowerCase();
  if (emailNorm === "") throw new AppError("VALIDATION", "email is required");
  if (password.length < 10) {
    throw new AppError(
      "VALIDATION",
      "password must be at least 10 characters",
    );
  }

  const [existing] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, emailNorm))
    .limit(1);
  if (existing !== undefined) {
    throw new AppError("CONFLICT", `user ${emailNorm} already exists`);
  }

  const passwordHash = await hashPassword(password);
  const [row] = await db
    .insert(users)
    .values({
      email: emailNorm,
      passwordHash,
      displayName: "Administrator",
      role: "admin",
    })
    .returning();
  if (row === undefined) throw new Error("createAdminUser: insert returned no row");
  return row;
}

/**
 * The API-boot hook. Idempotent: never touches the table once users exist.
 * A unique-violation race with a second API replica booting simultaneously is
 * swallowed — the other replica's admin already exists, which is the desired
 * outcome.
 */
export async function ensureBootstrapAdmin(): Promise<void> {
  const [row] = await db.select({ n: count() }).from(users);
  const userCount = row?.n ?? 0;

  if (userCount > 0) {
    if (config.BOOTSTRAP_ADMIN_EMAIL !== undefined) {
      logger.warn(
        "users already exist — BOOTSTRAP_ADMIN_* ignored (first-boot only). Create further admins via: just create-admin EMAIL PASSWORD",
      );
    }
    return;
  }

  if (
    config.BOOTSTRAP_ADMIN_EMAIL === undefined ||
    config.BOOTSTRAP_ADMIN_PASSWORD === undefined
  ) {
    if (hasOidc) {
      logger.info(
        "the users table is empty — the first successful OIDC login will become the instance admin",
      );
    } else {
      logger.warn(
        "the users table is empty and no BOOTSTRAP_ADMIN_EMAIL/BOOTSTRAP_ADMIN_PASSWORD are set — the instance has no admin. Create one with: just create-admin EMAIL PASSWORD",
      );
    }
    return;
  }

  try {
    const admin = await createAdminUser(
      config.BOOTSTRAP_ADMIN_EMAIL,
      config.BOOTSTRAP_ADMIN_PASSWORD,
    );
    logger.info(
      { adminId: admin.id, email: admin.email },
      "bootstrapped first-run admin from BOOTSTRAP_ADMIN_EMAIL",
    );
  } catch (err) {
    // A racing replica won the insert (either our own CONFLICT pre-check or
    // the DB's unique constraint, 23505). Fine — the admin exists.
    const pgCode = (err as { code?: string } | null)?.code;
    if (
      (err instanceof AppError && err.appCode === "CONFLICT") ||
      pgCode === "23505"
    ) {
      logger.info("bootstrap admin already exists (concurrent boot)");
      return;
    }
    throw err;
  }
}
