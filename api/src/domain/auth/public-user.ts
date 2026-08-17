import type { User } from "../../db/schema/index.js";

/**
 * The user shape exposed over tRPC (raz.9 security requirement): everything
 * except password_hash, which no procedure may ever return. This mapper is
 * the single gate — procedures return PublicUser, never the raw row.
 */
export interface PublicUser {
  id: string;
  email: string;
  displayName: string;
  uiLanguage: string;
  /** Sticky capture translate default (DESIGN §3) — the OS share target
   * reads it server-side (POST /share has no toggle of its own). */
  defaultTranslate: boolean;
  unitPref: "metric" | "imperial";
  role: "admin" | "user";
  /** ISO 8601 — the wire serializes Date to string; the type tells the truth
   * so client code (e.g. createdAt.toLocaleDateString()) cannot typecheck a
   * runtime string. */
  createdAt: string;
}

export function toPublicUser(user: User): PublicUser {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    uiLanguage: user.uiLanguage,
    defaultTranslate: user.defaultTranslate,
    unitPref: user.unitPref,
    role: user.role,
    createdAt: user.createdAt.toISOString(),
  };
}
