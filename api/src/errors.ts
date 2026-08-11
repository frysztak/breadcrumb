import { TRPCError } from "@trpc/server";

/**
 * Typed application error codes (TECH_DESIGN T5). Every domain error a
 * procedure can raise is an AppError with an appCode; the tRPC errorFormatter
 * (trpc/init.ts) copies the code into error.data.appCode so clients narrow on
 * a typed code instead of a message string. Codes not listed here are
 * transient/HTTP-level (timeouts, payload limits) and stay on tRPC's own
 * codes.
 */
export type AppCode =
  | "NOT_FOUND"
  | "CONFLICT"
  | "VALIDATION"
  | "RATE_LIMITED"
  | "VISION_UNAVAILABLE"
  | "DUPLICATE_SOURCE"
  | "MODEL_NOT_CONFIGURED"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "INTERNAL";

/**
 * A user-facing message as STABLE KEY + params (breadcrumb-raz.25, DESIGN
 * §7). Server code never writes prose in one language to a surface the
 * client renders: import_jobs.last_error and notification payloads store
 * this shape (JSON-serialized), and the web app translates `key` with the
 * user's UI language.
 *
 * - `key` is fully qualified for i18next, e.g. "inbox:error.exhausted" —
 *   namespace:key, mirroring the web locale files under
 *   web/src/i18n/locales/<lng>/<ns>.json.
 * - `params` interpolate into the ICU template (counts for plurals, names,
 *   …).
 * - `text` is the English fallback for LOGS and for clients that don't have
 *   a translation for the key (unknown key -> defaultValue). It is never
 *   the display path when the key resolves.
 */
export interface UserMessage {
  key: string;
  params?: Record<string, string | number>;
  /** English fallback — logs and unknown keys only, never the display path. */
  text?: string;
}

/** The subset of tRPC codes we map domain errors onto. */
export type AppTRPCode =
  | "BAD_REQUEST"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "PRECONDITION_FAILED"
  | "TOO_MANY_REQUESTS"
  | "INTERNAL_SERVER_ERROR";

const CODE_BY_APP: Record<AppCode, AppTRPCode> = {
  NOT_FOUND: "NOT_FOUND",
  CONFLICT: "CONFLICT",
  // Input-level failures are client bugs; BAD_REQUEST, not VALIDATION — tRPC
  // has no VALIDATION code and clients treat it as a contract violation.
  VALIDATION: "BAD_REQUEST",
  RATE_LIMITED: "TOO_MANY_REQUESTS",
  // Capability the install doesn't have (e.g. image import without a vision
  // model). Distinct from VALIDATION so the UI can disable the feature.
  VISION_UNAVAILABLE: "PRECONDITION_FAILED",
  DUPLICATE_SOURCE: "CONFLICT",
  MODEL_NOT_CONFIGURED: "PRECONDITION_FAILED",
  UNAUTHORIZED: "UNAUTHORIZED",
  FORBIDDEN: "FORBIDDEN",
  // Server-side surprise that is not the client's fault (e.g. the defensive
  // "insert returned no row" branch in the ingest write). The message is
  // still user-safe — internal implementation strings never ride along.
  INTERNAL: "INTERNAL_SERVER_ERROR",
};

export class AppError extends Error {
  constructor(
    public readonly appCode: AppCode,
    message: string,
  ) {
    super(message);
    this.name = "AppError";
  }
}

/**
 * Maps any thrown value to a TRPCError. AppError -> typed code with the
 * original kept as `cause`; TRPCError passes through untouched; anything else
 * becomes INTERNAL_SERVER_ERROR (with the original as cause for logging).
 */
export function toTRPCError(e: unknown): TRPCError {
  if (e instanceof TRPCError) return e;
  if (e instanceof AppError) {
    return new TRPCError({
      code: CODE_BY_APP[e.appCode],
      message: e.message,
      cause: e,
    });
  }
  const message =
    e instanceof Error ? `internal error: ${e.message}` : "internal error";
  return new TRPCError({ code: "INTERNAL_SERVER_ERROR", message, cause: e });
}

/** Reads `data.appCode` off a TRPCError when its cause is an AppError. */
export function appCodeOf(e: unknown): AppCode | undefined {
  return e instanceof AppError ? e.appCode : undefined;
}
