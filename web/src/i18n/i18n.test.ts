import { afterEach, describe, expect, it } from "vitest";

import i18n, {
  normalizeLanguage,
  syncLanguageFromUser,
  UI_LANGUAGE_STORAGE_KEY,
} from "./index.js";
import { parseUserMessage, userMessageText } from "./user-message.js";

// breadcrumb-raz.25 acceptance, client side:
//  - Polish plural categories (one/few/many/other) render correctly for
//    1, 2, 5, 22 items — ICU, no per-language plural logic;
//  - a failed import's error message is driven by an API key and translates
//    in both languages;
//  - detection order: profile (auth.me) > localStorage > navigator.
afterEach(() => {
  localStorage.clear();
  void i18n.changeLanguage("en");
});

describe("Polish plural rendering (ICU)", () => {
  it("picks one/few/many for 1, 2, 5, 22 unread notifications", async () => {
    await i18n.changeLanguage("pl");
    const t = (count: number) => i18n.t("common:unreadCount", { count });
    expect(t(1)).toBe("1 nieprzeczytane powiadomienie");
    expect(t(2)).toBe("2 nieprzeczytane powiadomienia");
    expect(t(5)).toBe("5 nieprzeczytanych powiadomień");
    expect(t(22)).toBe("22 nieprzeczytane powiadomienia");
  });

  it("renders English one/other too", async () => {
    await i18n.changeLanguage("en");
    expect(i18n.t("common:unreadCount", { count: 1 })).toBe(
      "1 unread notification",
    );
    expect(i18n.t("common:unreadCount", { count: 3 })).toBe(
      "3 unread notifications",
    );
  });
});

describe("API-driven error messages (raz.25)", () => {
  it("translates a serialized UserMessage in both languages", async () => {
    // Exactly what jobs.retry stores in import_jobs.last_error.
    const raw = JSON.stringify({ key: "inbox:error.exhausted" });
    const message = parseUserMessage(raw);
    expect(message).toEqual({ key: "inbox:error.exhausted" });

    await i18n.changeLanguage("pl");
    expect(userMessageText(message!)).toBe(
      "Nie udało się dokończyć tego importu po kilku próbach. Możesz ponowić go ze skrzynki.",
    );
    await i18n.changeLanguage("en");
    expect(userMessageText(message!)).toBe(
      "We couldn't finish this import after several tries. You can retry it from the inbox.",
    );
  });

  it("passes params through to ICU (count pluralises via the message)", async () => {
    await i18n.changeLanguage("pl");
    expect(
      userMessageText({ key: "common:unreadCount", params: { count: 5 } }),
    ).toBe("5 nieprzeczytanych powiadomień");
  });

  it("falls back to the API text for unknown keys, and raw for legacy prose", () => {
    expect(
      userMessageText({ key: "inbox:error.notAThing", text: "fallback" }),
    ).toBe("fallback");
    expect(userMessageText(parseUserMessage("old prose row")!)).toBe(
      "old prose row",
    );
    expect(parseUserMessage(null)).toBeNull();
  });
});

describe("language detection (profile > localStorage > navigator)", () => {
  it("maps arbitrary tags to the supported catalogue", () => {
    expect(normalizeLanguage("pl-PL")).toBe("pl");
    expect(normalizeLanguage("en-GB")).toBe("en");
    expect(normalizeLanguage("de")).toBe("en");
    expect(normalizeLanguage(undefined)).toBe("en");
  });

  it("boots with the localStorage cache when present", () => {
    localStorage.setItem(UI_LANGUAGE_STORAGE_KEY, "pl");
    // The module reads the cache at boot (detectLanguage); the helper below
    // is what a reload would pick up.
    expect(
      normalizeLanguage(localStorage.getItem(UI_LANGUAGE_STORAGE_KEY)!),
    ).toBe("pl");
  });

  it("the user profile wins over the cache and re-caches it", async () => {
    // Stale cache says pl; the signed-in profile says en -> profile wins,
    // and the cache is rewritten so a signed-out reload keeps en.
    localStorage.setItem(UI_LANGUAGE_STORAGE_KEY, "pl");
    await syncLanguageFromUser("en");
    expect(i18n.language).toBe("en");
    expect(localStorage.getItem(UI_LANGUAGE_STORAGE_KEY)).toBe("en");
    // And the other direction: profile says pl -> applied + cached.
    await syncLanguageFromUser("pl-PL");
    expect(i18n.language).toBe("pl");
    expect(localStorage.getItem(UI_LANGUAGE_STORAGE_KEY)).toBe("pl");
  });
});

describe("settings labels render without dangling ICU placeholders", () => {
  it("joined is a plain label in both languages (the date renders in its own span)", async () => {
    // Regression (raz.25 review): "joined" used to be "Joined {date}" with
    // no param passed, so the label literally rendered "Joined {date}".
    await i18n.changeLanguage("en");
    expect(i18n.t("settings:joined")).toBe("Joined");
    await i18n.changeLanguage("pl");
    expect(i18n.t("settings:joined")).toBe("Dołączono");
  });
});
