import { eq } from "drizzle-orm";
import { z } from "zod";

import { config, hasOidc } from "../../config.js";
import { db } from "../../db/client.js";
import { users } from "../../db/schema/index.js";
import { AppError } from "../../errors.js";
import {
  clearSessionCookie,
  setSessionCookie,
} from "../../domain/auth/cookies.js";
import {
  hashPassword,
  runDummyVerify,
  verifyPassword,
} from "../../domain/auth/passwords.js";
import { toPublicUser } from "../../domain/auth/public-user.js";
import { UI_LANGUAGES } from "../../domain/i18n.js";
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

// users.ui_language validation (raz.25): built from the SAME catalogue the
// web client imports (@breadcrumb/api/i18n), so the settings dropdown can
// never offer a value this rejects.
const uiLanguageSchema = z.enum(UI_LANGUAGES);

const invalidCredentials = () =>
  new AppError("UNAUTHORIZED", "invalid email or password");

export const authRouter = t.router({
  /** Signs in, sets the session cookie, returns the current user. */
  login: publicProcedure.input(loginSchema).mutation(async ({ ctx, input }) => {
    // OIDC-only instances have no password path at all: refuse before any
    // lookup or hashing, so the disabled form cannot be bypassed by posting
    // to the procedure directly.
    if (!config.PASSWORD_LOGIN_ENABLED) {
      throw new AppError(
        "FORBIDDEN",
        "password login is disabled on this instance",
      );
    }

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

    let passwordOk = false;
    if (user.passwordHash === null) {
      // OIDC-only accounts still incur one Argon2 verify, so this generic
      // failure cannot be timed to discover their authentication method.
      await runDummyVerify(input.password);
    } else {
      passwordOk = await verifyPassword(user.passwordHash, input.password);
    }
    if (!passwordOk || user.disabledAt !== null) {
      loginRateLimiter.recordFailure(input.email, ctx.req.ip);
      throw invalidCredentials();
    }

    loginRateLimiter.clear(input.email);
    const { token } = await createSession(user.id);
    setSessionCookie(ctx.res, token);
    return toPublicUser(user);
  }),

  /** Public login-screen capability; no secret or provider endpoint leaks.
   * `passwordLoginEnabled: false` is the OIDC-only instance: the login screen
   * drops the credential form and offers the provider alone. */
  oidcConfig: publicProcedure.query(() => ({
    enabled: hasOidc,
    providerName: hasOidc ? (config.OIDC_PROVIDER_NAME ?? null) : null,
    passwordLoginEnabled: config.PASSWORD_LOGIN_ENABLED,
  })),

  /** Revokes the session and clears the cookie. Safe when signed out. */
  logout: publicProcedure.mutation(async ({ ctx }) => {
    if (ctx.session !== null) {
      await revokeSessionByHash(ctx.session.tokenHash);
    }
    clearSessionCookie(ctx.res);
    return { ok: true };
  }),

  /**
   * Current user or null — the client's "am I signed in?" probe. The optional
   * diagnostic flag is used only by the browser extension setup screen: it
   * preserves the normal null contract while making a presented invalid
   * token distinguishable from a disabled token owner.
   */
  me: publicProcedure
    .input(z.object({ diagnostic: z.boolean().optional() }).optional())
    .query(({ ctx, input }) => {
      if (ctx.user === null && input?.diagnostic === true) {
        if (ctx.apiTokenFailure === "disabled-user") {
          throw new AppError("FORBIDDEN", "account is disabled");
        }
        throw new AppError("UNAUTHORIZED", "invalid API token");
      }
      return ctx.user === null ? null : toPublicUser(ctx.user);
    }),

  /** Verifies the current password, rehashes, and revokes every other
   * session. The current session stays signed in. */
  changePassword: protectedProcedure
    .input(changePasswordSchema)
    .mutation(async ({ ctx, input }) => {
      // A password that can never be used to sign in is not worth rotating.
      if (!config.PASSWORD_LOGIN_ENABLED) {
        throw new AppError(
          "FORBIDDEN",
          "password login is disabled on this instance",
        );
      }
      if (ctx.user.passwordHash === null) {
        throw new AppError(
          "FORBIDDEN",
          "password changes are unavailable for OIDC-only accounts",
        );
      }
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

  /**
   * Persists the caller's UI language on the user row (raz.25, DESIGN §7) —
   * the cross-device source of truth. The client also mirrors it to
   * localStorage for the signed-out / pre-auth state; the row wins on every
   * signed-in boot. Returns the updated user so the client can refresh its
   * auth.me cache from the result.
   */
  setUiLanguage: protectedProcedure
    .input(z.object({ language: uiLanguageSchema }))
    .mutation(async ({ ctx, input }) => {
      const [updated] = await db
        .update(users)
        .set({ uiLanguage: input.language })
        .where(eq(users.id, ctx.user.id))
        .returning();
      if (updated === undefined) {
        throw new AppError("NOT_FOUND", "user not found");
      }
      return toPublicUser(updated);
    }),

  /**
   * Persists the sticky capture translate default (DESIGN §3, 2dn.15): the
   * capture screen's toggle is mirrored to the user row so the OS share
   * target — which has no toggle of its own — reads the same preference
   * server-side. Returns the updated user (same contract as setUiLanguage).
   */
  setDefaultTranslate: protectedProcedure
    .input(z.object({ translate: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const [updated] = await db
        .update(users)
        .set({ defaultTranslate: input.translate })
        .where(eq(users.id, ctx.user.id))
        .returning();
      if (updated === undefined) {
        throw new AppError("NOT_FOUND", "user not found");
      }
      return toPublicUser(updated);
    }),
});
