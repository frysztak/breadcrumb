// Public entry of the @breadcrumb/api workspace package. Clients (web,
// extension) import types only — `import type { AppRouter } from
// "@breadcrumb/api"` — which the compiler erases, so no server code ever
// enters their bundles (TECH_DESIGN T5).
export { appRouter, type AppRouter } from "./trpc/router.js";
export type { Context } from "./context.js";
export {
  AppError,
  toTRPCError,
  type AppCode,
  type UserMessage,
} from "./errors.js";
export type { PublicUser } from "./domain/auth/public-user.js";
export { UI_LANGUAGES, type UiLanguage } from "./domain/i18n.js";
