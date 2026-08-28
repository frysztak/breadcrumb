// Identity tables (TECH_DESIGN T4): users, sessions, api_tokens. Mirrors the
// SQL sketch one-to-one. Session/API tokens are stored as SHA-256 hex of the
// opaque token, never the token itself (T11 Auth). Registration is
// admin-creates-users, so there is no signup path or unverified state.
import {
  boolean,
  index,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { pgTable } from "drizzle-orm/pg-core";

import { citext } from "../types.js";
import { apiTokenScope, unitPref, userRole } from "./enums.js";

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // citext: case-insensitive uniqueness — login normalises on lookup, the
    // constraint rejects case-variant duplicates at insert.
    email: citext("email").notNull().unique(),
    // Argon2id hash (raz.9), never the raw password. OIDC-only accounts have
    // no local credential, so this is nullable.
    passwordHash: text("password_hash"),
    // Stable OIDC identity mapping; email is mutable and is never the primary
    // OIDC lookup key. Both values are null for password-only accounts.
    oidcIssuer: text("oidc_issuer"),
    oidcSubject: text("oidc_subject"),
    displayName: text("display_name").notNull(),
    uiLanguage: text("ui_language").notNull().default("en"),
    // Sticky capture translate preference (DESIGN §3, UI_DESIGN §8.2): the
    // OS share target has no toggle of its own, so POST /share reads the
    // per-user default set from the capture screen.
    defaultTranslate: boolean("default_translate").notNull().default(true),
    unitPref: unitPref("unit_pref").notNull().default("metric"),
    role: userRole("role").notNull().default("user"),
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("users_oidc_identity_unique").on(
      table.oidcIssuer,
      table.oidcSubject,
    ),
  ],
);

export const sessions = pgTable(
  "sessions",
  {
    // SHA-256 hex of the opaque cookie token (T11 Auth).
    tokenHash: text("token_hash").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("sessions_user_id_idx").on(table.userId),
    // Cleanup job (raz.14/bg sweep) scans expired sessions.
    index("sessions_expires_at_idx").on(table.expiresAt),
  ],
);

export const apiTokens = pgTable("api_tokens", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull().unique(),
  name: text("name").notNull(),
  scope: apiTokenScope("scope").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
});

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
export type Session = typeof sessions.$inferSelect;
export type NewSession = typeof sessions.$inferInsert;
export type ApiToken = typeof apiTokens.$inferSelect;
export type NewApiToken = typeof apiTokens.$inferInsert;
