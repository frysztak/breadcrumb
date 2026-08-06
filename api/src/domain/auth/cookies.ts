import type { FastifyReply } from "fastify";
import "@fastify/cookie";

import { config } from "../../config.js";

// Session cookie (T10 / raz.9): name from config, HttpOnly, SameSite=Lax,
// Path=/. Secure only in production — local http dev would drop a Secure
// cookie, breaking login on localhost.
const SECURE = config.NODE_ENV === "production";
const MAX_AGE_SECONDS = config.SESSION_TTL_DAYS * 86_400;

const baseOptions = {
  httpOnly: true,
  sameSite: "lax" as const,
  path: "/",
  secure: SECURE,
};

export function setSessionCookie(
  res: FastifyReply,
  token: string,
): void {
  res.setCookie(config.SESSION_COOKIE_NAME, token, {
    ...baseOptions,
    maxAge: MAX_AGE_SECONDS,
  });
}

export function clearSessionCookie(res: FastifyReply): void {
  res.clearCookie(config.SESSION_COOKIE_NAME, { path: "/" });
}
