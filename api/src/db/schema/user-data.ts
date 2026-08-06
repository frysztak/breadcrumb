// Per-user tables (TECH_DESIGN T4): collections, collection_recipes,
// cook_log, nutrition_profiles, notifications. Owned rows cascade with the
// user (delete-user is a supported admin path, raz.10); notifications already
// cascade; comments/recipes keep their author attribution (no cascade) — that
// deletion path is raz.10's reassign-or-block decision.
import { desc, sql } from "drizzle-orm";
import {
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

import { users } from "./auth.js";
import { collectionKind } from "./enums.js";
import { recipes } from "./recipes.js";

export const collections = pgTable(
  "collections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    kind: collectionKind("kind").notNull().default("manual"),
    // NULL for manual; smart collections are Phase 2+.
    rule: jsonb("rule"),
  },
  (table) => [
    // "List my collections" is the table's primary access path.
    index("collections_owner_user_id_idx").on(table.ownerUserId),
  ],
);

export const collectionRecipes = pgTable(
  "collection_recipes",
  {
    collectionId: uuid("collection_id")
      .notNull()
      .references(() => collections.id, { onDelete: "cascade" }),
    recipeId: uuid("recipe_id")
      .notNull()
      .references(() => recipes.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.collectionId, table.recipeId] }),
    // User-controlled ordering (raz.17): a position must be unique within a
    // collection, else ordering depends on physical row order.
    unique("collection_recipes_collection_id_position_unique").on(
      table.collectionId,
      table.position,
    ),
    // Cascade target from recipes delete: indexed so the scan is a seek.
    index("collection_recipes_recipe_id_idx").on(table.recipeId),
  ],
);

export const cookLog = pgTable(
  "cook_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    recipeId: uuid("recipe_id")
      .notNull()
      .references(() => recipes.id, { onDelete: "cascade" }),
    cookedOn: date("cooked_on", { mode: "date" }).notNull(),
  },
  (table) => [
    // Dedupes double-submitted "I cooked this" (unique leading user_id also
    // serves the "what did I cook / how often" query).
    unique("cook_log_user_recipe_date_unique").on(
      table.userId,
      table.recipeId,
      table.cookedOn,
    ),
    index("cook_log_recipe_id_idx").on(table.recipeId),
  ],
);

export const nutritionProfiles = pgTable("nutrition_profiles", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  diet: text("diet"),
  allergies: jsonb("allergies"),
  targets: jsonb("targets"),
});

export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    payload: jsonb("payload").notNull(),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    // Partial: inbox lists unread only; the index skips read rows.
    index("notifications_unread_user_idx")
      .on(table.userId, desc(table.createdAt))
      .where(sql`${table.readAt} IS NULL`),
  ],
);

export type Collection = typeof collections.$inferSelect;
export type NewCollection = typeof collections.$inferInsert;
export type CollectionRecipe = typeof collectionRecipes.$inferSelect;
export type NewCollectionRecipe = typeof collectionRecipes.$inferInsert;
export type CookLog = typeof cookLog.$inferSelect;
export type NewCookLog = typeof cookLog.$inferInsert;
export type NutritionProfile = typeof nutritionProfiles.$inferSelect;
export type NewNutritionProfile = typeof nutritionProfiles.$inferInsert;
export type Notification = typeof notifications.$inferSelect;
export type NewNotification = typeof notifications.$inferInsert;
