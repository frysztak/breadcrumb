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
  unitPref: "metric" | "imperial";
  role: "admin" | "user";
  createdAt: Date;
}

export function toPublicUser(user: User): PublicUser {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    uiLanguage: user.uiLanguage,
    unitPref: user.unitPref,
    role: user.role,
    createdAt: user.createdAt,
  };
}
