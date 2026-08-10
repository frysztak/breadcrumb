import type { UserMessage } from "@breadcrumb/api";

import i18n from "./index.js";

/**
 * Renders a server-originated UserMessage (raz.25): the API stores a stable
 * key + params (JSON in import_jobs.last_error / notification payloads),
 * never prose in one language — the client translates. Resolution order:
 *
 *  1. the key resolves in the active language (ICU, so params with counts
 *     pluralise correctly), or the fallback language;
 *  2. otherwise the API's English `text` fallback (unknown/handler-supplied
 *     keys that predate a locale entry, legacy prose rows parsed loosely);
 *  3. otherwise the raw key.
 */
export function userMessageText(message: UserMessage): string {
  const translated = i18n.t(message.key, {
    defaultValue: message.text ?? message.key,
    ...message.params,
  });
  return translated;
}

/**
 * Parses the JSON-serialized UserMessage stored on a job row (raz.25).
 * Legacy rows hold plain prose — returned as-is via `text`.
 */
export function parseUserMessage(raw: string | null): UserMessage | null {
  if (raw === null || raw === "") return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      typeof (parsed as UserMessage).key === "string"
    ) {
      return parsed as UserMessage;
    }
  } catch {
    // Not JSON — legacy prose row. Use a key with no locale entry so the
    // resolver falls back to `text` (the raw prose) instead of translating.
  }
  return { key: "inbox:error.legacy", text: raw };
}
