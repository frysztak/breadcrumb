/**
 * Client-safe runtime export of the UI language catalogue (raz.25). The
 * package's "." entry is the SERVER entry (appRouter, db, …) — never import
 * it from a browser bundle. This subpath re-exports only the import-free
 * constants from domain/i18n.ts, so the web app shares ONE list with the
 * server's users.ui_language validation with zero server code in the bundle.
 */
export { UI_LANGUAGES, type UiLanguage } from "./domain/i18n.js";
