import i18n from "i18next";
import ICU from "i18next-icu";
import { initReactI18next } from "react-i18next";
import type { UiLanguage } from "@breadcrumb/api";
// The SAME catalogue the server validates users.ui_language against — the
// subpath is import-free, so no server code enters the bundle (unlike the
// package's "." entry, which is the server entry). The settings dropdown
// iterates this array, so it can never offer a language the API rejects.
import { UI_LANGUAGES } from "@breadcrumb/api/i18n";

import enAdmin from "./locales/en/admin.json";
import enAuth from "./locales/en/auth.json";
import enCapture from "./locales/en/capture.json";
import enCollections from "./locales/en/collections.json";
import enCommon from "./locales/en/common.json";
import enFoods from "./locales/en/foods.json";
import enInbox from "./locales/en/inbox.json";
import enLibrary from "./locales/en/library.json";
import enRecipe from "./locales/en/recipe.json";
import enReview from "./locales/en/review.json";
import enSettings from "./locales/en/settings.json";
import enShare from "./locales/en/share.json";
import plAdmin from "./locales/pl/admin.json";
import plAuth from "./locales/pl/auth.json";
import plCapture from "./locales/pl/capture.json";
import plCollections from "./locales/pl/collections.json";
import plCommon from "./locales/pl/common.json";
import plFoods from "./locales/pl/foods.json";
import plInbox from "./locales/pl/inbox.json";
import plLibrary from "./locales/pl/library.json";
import plRecipe from "./locales/pl/recipe.json";
import plReview from "./locales/pl/review.json";
import plSettings from "./locales/pl/settings.json";
import plShare from "./locales/pl/share.json";

/**
 * UI language catalogue (breadcrumb-raz.25, DESIGN §7) — single source of
 * truth, re-exported from the api workspace (@breadcrumb/api/i18n), which
 * also gates users.ui_language server-side.
 */
export { UI_LANGUAGES };

/**
 * One JSON per namespace per language (raz.25 contract): common, auth,
 * library, capture, inbox, review, recipe, foods, collections, settings,
 * admin. Server-originated UserMessage keys are i18next-qualified
 * (namespace:key) and resolve against these files verbatim — see
 * user-message.ts.
 */
export const NAMESPACES = [
  "common",
  "auth",
  "library",
  "capture",
  "inbox",
  "review",
  "recipe",
  "foods",
  "collections",
  "settings",
  "share",
  "admin",
] as const;

/** localStorage key caching the last active language (signed-out state). */
export const UI_LANGUAGE_STORAGE_KEY = "breadcrumb.uiLanguage";

/**
 * Closest supported language for an arbitrary tag: "pl-PL" -> "pl",
 * "de" -> "en". Anything that isn't Polish falls back to en.
 */
export function normalizeLanguage(tag: string | null | undefined): UiLanguage {
  return tag?.split("-")[0]?.toLowerCase() === "pl" ? "pl" : "en";
}

/**
 * Detection (raz.25 order): the signed-in user's ui_language (auth.me) wins
 * — synced by syncLanguageFromUser from the route guard — then the
 * localStorage cache (signed-out continuity), then navigator as last resort.
 */
function detectLanguage(): UiLanguage {
  try {
    const stored = localStorage.getItem(UI_LANGUAGE_STORAGE_KEY);
    if (stored !== null) return normalizeLanguage(stored);
  } catch {
    // localStorage unavailable (private mode) — fall through to navigator.
  }
  return normalizeLanguage(
    typeof navigator === "undefined" ? undefined : navigator.language,
  );
}

void i18n
  .use(ICU)
  .use(initReactI18next)
  .init({
    resources: {
      en: {
        common: enCommon,
        auth: enAuth,
        library: enLibrary,
        capture: enCapture,
        inbox: enInbox,
        review: enReview,
        recipe: enRecipe,
        foods: enFoods,
        collections: enCollections,
        settings: enSettings,
        share: enShare,
        admin: enAdmin,
      },
      pl: {
        common: plCommon,
        auth: plAuth,
        library: plLibrary,
        capture: plCapture,
        inbox: plInbox,
        review: plReview,
        recipe: plRecipe,
        foods: plFoods,
        collections: plCollections,
        settings: plSettings,
        share: plShare,
        admin: plAdmin,
      },
    },
    lng: detectLanguage(),
    fallbackLng: "en",
    ns: NAMESPACES,
    defaultNS: "common",
    // ICU plugin renders the strings (intl-messageformat); React already
    // escapes, and ICU needs raw values (e.g. "1,000").
    interpolation: { escapeValue: false },
    returnEmptyString: false,
  });

/**
 * Profile-first sync (raz.25 detection order): the signed-in user's
 * ui_language beats localStorage and navigator. Called from the _app route
 * guard once auth.me resolves, before the shell renders. Also caches to
 * localStorage so the signed-out login screen keeps the same language.
 *
 * Returns the changeLanguage promise so callers can AWAIT it: i18next sets
 * this.language only after the (async) resource load completes, so a
 * fire-and-forget call lets the first render paint in the detected
 * (localStorage/navigator) language before the profile language lands —
 * the English-then-Polish flash a cross-device sign-in would otherwise
 * show. Awaiting in beforeLoad blocks the first paint until the switch
 * completes.
 */
export function syncLanguageFromUser(
  uiLanguage: string | undefined,
): Promise<void> {
  const language = normalizeLanguage(uiLanguage);
  const switching =
    i18n.language !== language
      ? i18n.changeLanguage(language).then(() => undefined)
      : Promise.resolve();
  try {
    localStorage.setItem(UI_LANGUAGE_STORAGE_KEY, language);
  } catch {
    // Non-fatal: the server row is the durable source of truth.
  }
  return switching;
}

/**
 * Explicit switch (settings page): applies the language to the running
 * instance and refreshes the local cache. The SERVER row is written by
 * auth.setUiLanguage — this is the client half of that call.
 */
export function applyUiLanguage(language: UiLanguage): void {
  if (i18n.language !== language) {
    void i18n.changeLanguage(language);
  }
  try {
    localStorage.setItem(UI_LANGUAGE_STORAGE_KEY, language);
  } catch {
    // Non-fatal: the server row is the durable source of truth.
  }
}

export default i18n;
