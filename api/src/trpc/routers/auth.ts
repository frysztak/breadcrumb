import { eq } from "drizzle-orm";
import { z } from "zod";

import { db } from "../../db/client.js";
import { users } from "../../db/schema/index.js";
import { AppError } from "../../errors.js";
import { clearSessionCookie, setSessionCookie } from "../../domain/auth/cookies.js";
import {
  hashPassword,
  runDummyVerify,
  verifyPassword,
} from "../../domain/auth/passwords.js";
import { toPublicUser } from "../../domain/auth/public-user.js";
import { loginRateLimiter } from "../../domain/auth/rate-limit.js";
import {
  createSession,
  revokeAllForUser,
  revokeSessionByHash,
} from "../../domain/auth/sessions.js";
import { protectedProcedure, publicProcedure, t } from "../init.js";

// Password policy (raz.9): min 10 chars, enforced in the Zod input schemas —
// the hasher accepts anything. Login accepts any non-empty password so every
// failed attempt hits the identical generic error path (timing + message);
// <10-char values simply can never match a stored hash.
const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(1),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(10),
});

const invalidCredentials = () =>
  new AppError("UNAUTHORIZED", "invalid email or password");

export const authRouter = t.router({
  /** Signs in, sets the session cookie, returns the current user. */
  login: publicProcedure
    .input(loginSchema)
    .mutation(async ({ ctx, input }) => {
      // Sliding per-email + per-IP window; blocked attempts are recorded too,
      // so a sustained attack keeps the window extended instead of re-arming.
      if (loginRateLimiter.isBlocked(input.email, ctx.req.ip)) {
        loginRateLimiter.recordFailure(input.email, ctx.req.ip);
        throw new AppError(
          "RATE_LIMITED",
          "too many failed login attempts, try again later",
        );
      }

      const [user] = await db
        .select()
        .from(users)
        .where(eq(users.email, input.email))
        .limit(1);

      if (user === undefined) {
        // Burn one real argon2 verify so the unknown-email path costs the
        // same wall time as a wrong password (no account-enumeration timing).
        await runDummyVerify(input.password);
        loginRateLimiter.recordFailure(input.email, ctx.req.ip);
        throw invalidCredentials();
      }

      const passwordOk = await verifyPassword(
        user.passwordHash,
        input.password,
      );
      if (!passwordOk || user.disabledAt !== null) {
        loginRateLimiter.recordFailure(input.email, ctx.req.ip);
        throw invalidCredentials();
      }

      loginRateLimiter.clear(input.email);
      const { token } = await createSession(user.id);
      setSessionCookie(ctx.res, token);
      return toPublicUser(user);
    }),

  /** Revokes the session and clears the cookie. Safe when signed out. */
  logout: publicProcedure.mutation(async ({ ctx }) => {
    if (ctx.session !== null) {
      await revokeSessionByHash(ctx.session.tokenHash);
    }
    clearSessionCookie(ctx.res);
    return { ok: true };
  }),

  /** Current user or null — the client's "am I signed in?" probe. */
  me: publicProcedure.query(({ ctx }) =>
    ctx.user === null ? null : toPublicUser(ctx.user),
  ),

  /** Verifies the current password, rehashes, and revokes every other
   * session. The current session stays signed in. */
  changePassword: protectedProcedure
    .input(changePasswordSchema)
    .mutation(async ({ ctx, input }) => {
      const currentOk = await verifyPassword(
        ctx.user.passwordHash,
        input.currentPassword,
      );
      if (!currentOk) {
        throw new AppError("UNAUTHORIZED", "current password is incorrect");
      }

      const newHash = await hashPassword(input.newPassword);
      await db
        .update(users)
        .set({ passwordHash: newHash })
        .where(eq(users.id, ctx.user.id));

      // Revoke every OTHER session. Cookie auth keeps the current one; API-
      // token auth (ctx.session is null) revokes all cookie sessions, so a
      // stolen cookie dies with the password rotation (raz.9 review finding).
      await revokeAllForUser(ctx.user.id, ctx.session?.tokenHash);
      return { ok: true };
    }),
});
