import { createAdminUser } from "../domain/auth/bootstrap.js";
import { pool } from "../db/client.js";
import { logger } from "../logger.js";

// Operator CLI (breadcrumb-raz.10): create an admin account by hand.
//
//   just create-admin admin@example.com 'a-long-password'
//
// The first-run bootstrap (BOOTSTRAP_ADMIN_EMAIL/PASSWORD) covers the empty
// DB; this is the path for every later admin, and for fixing an instance
// that booted with no bootstrap vars. Errors (existing email, weak password)
// exit non-zero with a readable message.

const [email, password] = process.argv.slice(2);
if (email === undefined || password === undefined) {
  logger.error("usage: bun src/scripts/create-admin.ts EMAIL PASSWORD");
  process.exitCode = 1;
} else {
  try {
    const admin = await createAdminUser(email, password);
    logger.info(
      { adminId: admin.id, email: admin.email },
      "created admin account",
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error({ err }, `failed to create admin: ${message}`);
    process.exitCode = 1;
  }
}

await pool.end();
