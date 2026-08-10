/**
 * UI languages (breadcrumb-raz.25, DESIGN §7). The instance-level enabled
 * list (admin-set) is a later feature; for now the catalogue ships en + pl —
 * the two languages raz.25 scaffolds.
 *
 * This module is deliberately IMPORT-FREE: it is the single source of truth
 * for the catalogue, re-exported to clients through the @breadcrumb/api/i18n
 * subpath (api/src/i18n.ts), which bundlers can include without dragging in
 * the server entry. The web app imports the SAME array, so the settings
 * dropdown can never offer a language users.ui_language validation rejects.
 * users.ui_language is validated against this list server-side (see the
 * auth router).
 */
export const UI_LANGUAGES = ["en", "pl"] as const;
export type UiLanguage = (typeof UI_LANGUAGES)[number];
