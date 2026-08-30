import { z } from "zod";

// Optional OpenAI-compatible services default to the main LLM endpoint when
// unset, so apply fallbacks before validation rather than inside the schema.
const env = { ...process.env };
if (
  env.EMBEDDING_BASE_URL === undefined &&
  env.BREADCRUMB_LLM_BASE_URL !== undefined
) {
  env.EMBEDDING_BASE_URL = env.BREADCRUMB_LLM_BASE_URL;
}
if (
  env.TRANSCRIPTION_BASE_URL === undefined &&
  env.BREADCRUMB_LLM_BASE_URL !== undefined
) {
  env.TRANSCRIPTION_BASE_URL = env.BREADCRUMB_LLM_BASE_URL;
}

/**
 * Env booleans are parsed EXPLICITLY, never with z.coerce.boolean(): JS
 * Boolean("false") is true, so an operator writing =false would silently get
 * the opposite of what they asked for. An empty value counts as unset (the
 * fallback wins); anything other than a recognized truthy/falsy token fails
 * config validation loudly instead.
 */
const booleanFlag = (fallback: boolean) =>
  z
    .string()
    .optional()
    .transform((raw) => {
      const v = raw?.trim().toLowerCase() ?? "";
      if (v === "") return fallback;
      if (["true", "1", "yes", "on"].includes(v)) return true;
      if (["false", "0", "no", "off"].includes(v)) return false;
      throw new Error('must be "true" or "false"');
    });

const configSchema = z
  .object({
    NODE_ENV: z
      .enum(["development", "production", "test"])
      .default("development"),
    PORT: z.coerce.number().default(3000),
    HOST: z.string().default("0.0.0.0"),
    DATABASE_URL: z.url(),
    DATABASE_POOL_MAX: z.coerce.number().default(10),
    SESSION_COOKIE_NAME: z.string().default("breadcrumb_session"),
    SESSION_TTL_DAYS: z.coerce.number().default(30),
    // OIDC follows Pennywise's deployment contract. The four connection
    // values are validated as an all-or-nothing group below.
    OIDC_ISSUER: z.url().optional(),
    OIDC_CLIENT_ID: z.string().trim().min(1).optional(),
    OIDC_CLIENT_SECRET: z.string().min(1).optional(),
    OIDC_REDIRECT_URL: z.url().optional(),
    OIDC_PROVIDER_NAME: z.string().trim().min(1).optional(),
    // OIDC-only mode: turns off the email/password form and the login
    // procedure behind it, leaving the provider as the sole way in. Refused
    // without a complete OIDC config below — nobody could sign in.
    PASSWORD_LOGIN_ENABLED: booleanFlag(true),
    BLOB_BACKEND: z.enum(["fs", "s3"]).default("fs"),
    BLOB_FS_ROOT: z.string().default("./data/blobs"),
    S3_ENDPOINT: z.url().optional(),
    S3_BUCKET: z.string().optional(),
    S3_REGION: z.string().optional(),
    S3_ACCESS_KEY_ID: z.string().optional(),
    S3_SECRET_ACCESS_KEY: z.string().optional(),
    BREADCRUMB_LLM_BASE_URL: z.url().optional(),
    BREADCRUMB_LLM_API_KEY: z.string().optional(),
    MODEL_EXTRACTION: z.string().optional(),
    MODEL_VISION: z.string().optional(),
    MODEL_CHEAP: z.string().optional(),
    EMBEDDING_BASE_URL: z.url().optional(),
    EMBEDDING_MODEL: z.string().optional(),
    // Social-video speech-to-text. The endpoint speaks the OpenAI-compatible
    // /v1/audio/transcriptions contract and may be the main provider or a
    // local faster-whisper sidecar.
    TRANSCRIPTION_BASE_URL: z.url().optional(),
    TRANSCRIPTION_API_KEY: z.string().optional(),
    MODEL_TRANSCRIPTION: z.string().optional(),
    // A Netscape-format Instagram cookie jar exported by the operator. Store
    // only its path in config; the worker copies the read-only secret per job
    // because yt-dlp rewrites every --cookies file when it exits.
    INSTAGRAM_COOKIES_FILE: z.string().min(1).optional(),
    YT_DLP_PATH: z.string().min(1).default("yt-dlp"),
    FFMPEG_PATH: z.string().min(1).default("ffmpeg"),
    FFPROBE_PATH: z.string().min(1).default("ffprobe"),
    PRIMARY_LANGUAGE: z
      .string()
      .regex(
        /^[a-z]{2}$/,
        "PRIMARY_LANGUAGE must be an ISO 639-1 code (two lowercase letters)",
      )
      .default("en"),
    // T7.5: daily token budgets. Generous defaults; specific limits deferred
    // (DESIGN.md §11 Q2). 0 disables the check.
    AI_USER_DAILY_TOKEN_BUDGET: z.coerce.number().default(2_000_000),
    AI_INSTANCE_DAILY_TOKEN_CEILING: z.coerce.number().default(50_000_000),
    // Dev-only: unknown paths are proxied to the Vite dev server (T11).
    WEB_DEV_URL: z.url().default("http://localhost:5173"),
    // Prod-only: directory served by @fastify/static, resolved relative to
    // this package's root (api/).
    WEB_DIST: z.string().default("../web/dist"),
    // First-run bootstrap admin (raz.10): created at API boot ONLY when the
    // users table is empty. Both must be set together — superRefine below.
    BOOTSTRAP_ADMIN_EMAIL: z.string().trim().toLowerCase().email().optional(),
    BOOTSTRAP_ADMIN_PASSWORD: z.string().min(10).optional(),
    // Dev/test only: lets the fetch task (2dn.2) fetch private-network URLs
    // (localhost test servers). The SSRF guard (private-IP rejection at both
    // DNS-lookup and connect time) is bypassed entirely when true — never
    // set this in production.
    FETCH_ALLOW_PRIVATE_NETWORK: booleanFlag(false),
  })
  .superRefine((val, ctx) => {
    if (val.BLOB_BACKEND !== "s3") return;
    const s3Keys = [
      "S3_ENDPOINT",
      "S3_BUCKET",
      "S3_REGION",
      "S3_ACCESS_KEY_ID",
      "S3_SECRET_ACCESS_KEY",
    ] as const;
    for (const key of s3Keys) {
      if (val[key] === undefined) {
        ctx.addIssue({
          code: "custom",
          path: [key],
          message: "required when BLOB_BACKEND=s3",
        });
      }
    }
  })
  .superRefine((val, ctx) => {
    // Bootstrap vars are a pair: an email without a password (or vice versa)
    // is an operator error, not a feature.
    const hasEmail = val.BOOTSTRAP_ADMIN_EMAIL !== undefined;
    const hasPassword = val.BOOTSTRAP_ADMIN_PASSWORD !== undefined;
    if (hasEmail !== hasPassword) {
      ctx.addIssue({
        code: "custom",
        path: [hasEmail ? "BOOTSTRAP_ADMIN_PASSWORD" : "BOOTSTRAP_ADMIN_EMAIL"],
        message:
          "BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD must be set together",
      });
    }
  })
  .superRefine((val, ctx) => {
    const oidcKeys = [
      "OIDC_ISSUER",
      "OIDC_CLIENT_ID",
      "OIDC_CLIENT_SECRET",
      "OIDC_REDIRECT_URL",
    ] as const;
    const configured = oidcKeys.filter((key) => val[key] !== undefined);

    if (configured.length > 0 && configured.length < oidcKeys.length) {
      for (const key of oidcKeys) {
        if (val[key] === undefined) {
          ctx.addIssue({
            code: "custom",
            path: [key],
            message: "required when any OIDC_* connection value is set",
          });
        }
      }
    }
    if (
      val.OIDC_PROVIDER_NAME !== undefined &&
      configured.length !== oidcKeys.length
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["OIDC_PROVIDER_NAME"],
        message: "requires a complete OIDC configuration",
      });
    }
  })
  .superRefine((val, ctx) => {
    // Disabling passwords without a provider would lock every user out, so
    // the instance refuses to boot rather than starting unreachable.
    if (val.PASSWORD_LOGIN_ENABLED || val.OIDC_ISSUER !== undefined) return;
    ctx.addIssue({
      code: "custom",
      path: ["PASSWORD_LOGIN_ENABLED"],
      message:
        "cannot be false without a complete OIDC configuration — no sign-in method would remain",
    });
  });

export type Config = z.infer<typeof configSchema>;

// Parsed once at module load. A bad config throws a readable ZodError and the
// process exits non-zero — fail at boot, not at the first LLM call.
export const config = configSchema.parse(env);

// Derived capability flags: model vars absent => that feature is disabled.
export const hasLlm = config.BREADCRUMB_LLM_BASE_URL !== undefined;
export const hasOidc = config.OIDC_ISSUER !== undefined;
export const hasVision = config.MODEL_VISION !== undefined;
export const hasEmbeddings = config.EMBEDDING_MODEL !== undefined;
export const hasTranscription =
  config.MODEL_TRANSCRIPTION !== undefined &&
  config.TRANSCRIPTION_BASE_URL !== undefined;

/** Same shape as `config`, safe to log: secrets replaced with placeholders. */
export const configForLog: Config = {
  ...config,
  DATABASE_URL: scrubPassword(config.DATABASE_URL),
  BREADCRUMB_LLM_API_KEY:
    config.BREADCRUMB_LLM_API_KEY === undefined ? undefined : "[redacted]",
  OIDC_CLIENT_SECRET:
    config.OIDC_CLIENT_SECRET === undefined ? undefined : "[redacted]",
  TRANSCRIPTION_API_KEY:
    config.TRANSCRIPTION_API_KEY === undefined ? undefined : "[redacted]",
  S3_ACCESS_KEY_ID:
    config.S3_ACCESS_KEY_ID === undefined ? undefined : "[redacted]",
  S3_SECRET_ACCESS_KEY:
    config.S3_SECRET_ACCESS_KEY === undefined ? undefined : "[redacted]",
  BOOTSTRAP_ADMIN_PASSWORD:
    config.BOOTSTRAP_ADMIN_PASSWORD === undefined ? undefined : "[redacted]",
};

function scrubPassword(url: string): string {
  const parsed = new URL(url);
  if (parsed.password !== "") parsed.password = "[redacted]";
  return parsed.toString();
}
