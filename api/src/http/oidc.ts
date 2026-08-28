import { createHash, createHmac, timingSafeEqual } from "node:crypto";

import type { FastifyPluginAsync, FastifyReply } from "fastify";
import "@fastify/cookie";
import * as oidc from "openid-client";
import { z } from "zod";

import { config, hasOidc } from "../config.js";
import {
  getOidcClient,
  OidcIdentityClaimsError,
  provisionOidcUser,
  type OidcAuthorizationRequest,
  type OidcClient,
} from "../domain/auth/oidc.js";
import { AppError } from "../errors.js";
import { setSessionCookie } from "../domain/auth/cookies.js";
import { createSession } from "../domain/auth/sessions.js";

const CALLBACK_COOKIE_PREFIX = "breadcrumb_oidc_callback";
const CALLBACK_PATH = "/auth/oidc/callback";
const CALLBACK_TTL_SECONDS = 10 * 60;
const callbackCookiePath =
  config.OIDC_REDIRECT_URL === undefined
    ? CALLBACK_PATH
    : new URL(config.OIDC_REDIRECT_URL).pathname;

const callbackCookieSchema = z.object({
  state: z.string().min(1),
  nonce: z.string().min(1),
  codeVerifier: z.string().min(1),
  issuedAt: z.number().int().nonnegative(),
});

type CallbackCookie = z.infer<typeof callbackCookieSchema>;

const callbackCookieOptions = {
  httpOnly: true,
  sameSite: "lax" as const,
  secure: config.NODE_ENV === "production",
  path: callbackCookiePath,
  maxAge: CALLBACK_TTL_SECONDS,
};
const callbackCookieClearOptions = { path: callbackCookiePath };

export interface OidcRoutesOptions {
  /** Test seam; production uses the discovered openid-client implementation. */
  client?: OidcClient;
}

/**
 * Browser OIDC endpoints. The app session remains Breadcrumb's existing
 * opaque, HttpOnly session cookie — OIDC tokens are never stored or exposed
 * to the web client.
 */
export const oidcRoutes: FastifyPluginAsync<OidcRoutesOptions> = async (
  app,
  options,
) => {
  const resolveClient = (): Promise<OidcClient> =>
    options.client === undefined
      ? getOidcClient()
      : Promise.resolve(options.client);

  app.get("/auth/oidc/login", async (req, reply) => {
    if (!hasOidc) {
      return reply.code(404).send({ error: "OIDC is not configured" });
    }

    const request: OidcAuthorizationRequest = {
      state: oidc.randomState(),
      nonce: oidc.randomNonce(),
      codeVerifier: oidc.randomPKCECodeVerifier(),
    };
    try {
      const client = await resolveClient();
      const authorizationUrl = await client.authorizationUrl(request);
      reply.setCookie(
        callbackCookieName(request.state),
        encodeCallbackCookie(request),
        callbackCookieOptions,
      );
      return reply.redirect(authorizationUrl);
    } catch (err) {
      // Do not log provider responses: they can contain authorization codes or
      // access tokens. The stage, reason, and error class are safe diagnostics.
      req.log.error(
        oidcErrorFields("authorization_initialization", err),
        "OIDC authorization initialization failed",
      );
      return oidcFailure(reply);
    }
  });

  app.get("/auth/oidc/callback", async (req, reply) => {
    if (!hasOidc) {
      return reply.code(404).send({ error: "OIDC is not configured" });
    }

    const callbackUrl = callbackUrlForRequest(req.url);
    const state = callbackUrl.searchParams.get("state");
    if (state === null) {
      req.log.warn(
        { oidcStage: "callback_validation", oidcReason: "missing_state" },
        "OIDC sign-in failed",
      );
      return oidcFailure(reply);
    }

    const callback = decodeCallbackCookie(
      req.cookies[callbackCookieName(state)],
    );
    if (
      callback === null ||
      callbackUrl.searchParams.has("error") ||
      callbackUrl.searchParams.get("code") === null ||
      !sameValue(callback.state, state)
    ) {
      req.log.warn(
        {
          oidcStage: "callback_validation",
          oidcReason: callbackUrl.searchParams.has("error")
            ? "provider_error_response"
            : "invalid_state_or_callback",
        },
        "OIDC sign-in failed",
      );
      return oidcFailure(reply, state);
    }

    let stage: OidcFailureStage = "authorization_initialization";
    try {
      const client = await resolveClient();
      stage = "token_exchange";
      const identity = await client.exchange(callbackUrl, {
        state: callback.state,
        nonce: callback.nonce,
        codeVerifier: callback.codeVerifier,
      });
      stage = "user_provisioning";
      const user = await provisionOidcUser(identity);
      if (user.disabledAt !== null) {
        req.log.warn(
          { oidcStage: stage, oidcReason: "disabled_account" },
          "OIDC sign-in failed",
        );
        return oidcFailure(reply, state);
      }

      const { token } = await createSession(user.id);
      setSessionCookie(reply, token);
      reply.clearCookie(
        callbackCookieName(callback.state),
        callbackCookieClearOptions,
      );
      return reply.code(303).redirect("/library");
    } catch (err) {
      // See the login-route catch above: callback errors can carry token data.
      req.log.warn(oidcErrorFields(stage, err), "OIDC sign-in failed");
      return oidcFailure(reply, state);
    }
  });
};

function encodeCallbackCookie(request: OidcAuthorizationRequest): string {
  const payload = Buffer.from(
    JSON.stringify({ ...request, issuedAt: Date.now() }),
  ).toString("base64url");
  return `${payload}.${sign(payload)}`;
}

function decodeCallbackCookie(
  value: string | undefined,
): CallbackCookie | null {
  if (value === undefined) return null;

  const [payload, signature, ...rest] = value.split(".");
  if (payload === undefined || signature === undefined || rest.length > 0) {
    return null;
  }
  if (!sameValue(sign(payload), signature)) return null;

  try {
    const parsed = callbackCookieSchema.safeParse(
      JSON.parse(Buffer.from(payload, "base64url").toString("utf8")),
    );
    if (!parsed.success) return null;

    const ageMs = Date.now() - parsed.data.issuedAt;
    if (ageMs < 0 || ageMs > CALLBACK_TTL_SECONDS * 1_000) return null;
    return parsed.data;
  } catch {
    return null;
  }
}

function sign(value: string): string {
  const secret = config.OIDC_CLIENT_SECRET;
  if (secret === undefined) throw new Error("OIDC is not configured");
  return createHmac("sha256", secret).update(value).digest("base64url");
}

function callbackCookieName(state: string): string {
  // The state is random, but hash it so untrusted callback input never becomes
  // a raw cookie name. Each login tab then keeps an independent verifier.
  return `${CALLBACK_COOKIE_PREFIX}_${createHash("sha256")
    .update(state)
    .digest("base64url")}`;
}

function sameValue(expected: string, received: string | null): boolean {
  if (received === null) return false;
  const expectedBytes = Buffer.from(expected);
  const receivedBytes = Buffer.from(received);
  return (
    expectedBytes.length === receivedBytes.length &&
    timingSafeEqual(expectedBytes, receivedBytes)
  );
}

function callbackUrlForRequest(requestUrl: string): URL {
  const redirectUrl = config.OIDC_REDIRECT_URL;
  if (redirectUrl === undefined) throw new Error("OIDC is not configured");

  // openid-client uses this URL's origin and path as redirect_uri during the
  // token exchange, so it must be the configured, provider-registered URL —
  // never the backend's internal host behind a reverse proxy.
  const callbackUrl = new URL(redirectUrl);
  const incoming = new URL(requestUrl, "http://localhost");
  for (const [key, value] of incoming.searchParams) {
    callbackUrl.searchParams.append(key, value);
  }
  return callbackUrl;
}

type OidcFailureStage =
  | "authorization_initialization"
  | "callback_validation"
  | "token_exchange"
  | "user_provisioning";

function oidcFailure(reply: FastifyReply, state?: string): FastifyReply {
  if (state !== undefined) {
    reply.clearCookie(callbackCookieName(state), callbackCookieClearOptions);
  }
  return reply.code(303).redirect("/login?oidc=error");
}

function oidcErrorFields(stage: OidcFailureStage, err: unknown) {
  return {
    oidcStage: stage,
    oidcReason:
      err instanceof OidcIdentityClaimsError
        ? err.reason
        : err instanceof AppError
          ? `app_${err.appCode.toLowerCase()}`
          : "client_error",
    oidcError: errorName(err),
  };
}

function errorName(err: unknown): string {
  return err instanceof Error ? err.name : "UnknownError";
}
