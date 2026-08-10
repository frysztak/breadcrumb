// Recipe domain tables (TECH_DESIGN T4): recipes, ingredient_lines, steps,
// recipe_images, tags, recipe_tags, sources, comments. Mirrors the SQL sketch
// one-to-one. blob_id FKs on recipe_images/sources were unconstrained in raz.5
// (blobs did not exist yet); the references() below are emitted as follow-up
// ALTERs in migration 0004 (breadcrumb-raz.7).
import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { AnyPgColumn } from "drizzle-orm/pg-core";

import { citext, halfvec, tsvector } from "../types.js";
import { users } from "./auth.js";
import { blobs } from "./blobs.js";
import { matchState, recipeState, sourceKind } from "./enums.js";
import { foods, units } from "./foods.js";

export const recipes = pgTable(
  "recipes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    title: text("title").notNull(),
    // ISO 639-1; NULL is legal (manual entry before the import pipeline sets
    // a language).
    language: text("language"),
    servings: numeric("servings"),
    notes: text("notes"),
    state: recipeState("state").notNull().default("draft"),
    authorUserId: uuid("author_user_id").references(() => users.id),
    importedByUserId: uuid("imported_by_user_id").references(() => users.id),
    // Circular FK: nullable until images exist. Declared lazily so drizzle-kit
    // emits the constraint in a follow-up ALTER after recipe_images. The
    // AnyPgColumn annotation breaks TS's circular type inference (TS7022/24).
    mainImageId: uuid("main_image_id").references(
      (): AnyPgColumn => recipeImages.id,
    ),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    // Bumped on every write (optimistic-ish, T4 note).
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    // Title + notes for now; steps/tags/foods folded in at Phase 2 (T9).
    // simple config + immutable unaccent wrapper from migration 0000 (T9:
    // language-guessing does worse on a mixed-language corpus).
    searchTsv: tsvector("search_tsv").generatedAlwaysAs(
      sql`to_tsvector('simple', immutable_unaccent(title || ' ' || coalesce(notes, '')))`,
    ),
    // NULL is legal and normal (no embedding provider configured).
    embedding: halfvec("embedding", { dimensions: 1024 }),
  },
  (table) => [
    index("recipes_search_tsv_gin_idx").using("gin", sql`${table.searchTsv}`),
    // Cursor pagination (T13 library grid).
    index("recipes_created_at_id_idx").on(table.createdAt, table.id),
    // Library lists active recipes only; partial so the cursor scan skips
    // archived rows.
    index("recipes_active_created_at_id_idx")
      .on(table.createdAt, table.id)
      .where(sql`${table.archivedAt} IS NULL`),
    // Vector index override (issue notes): vchordrq, not HNSW.
    index("recipes_embedding_vchordrq_idx")
      .using("vchordrq", sql`${table.embedding} halfvec_cosine_ops`)
      .with({ options: "'residual_quantization = true'" }),
  ],
);

export const ingredientLines = pgTable(
  "ingredient_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    recipeId: uuid("recipe_id")
      .notNull()
      .references(() => recipes.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    // max NULL = single value; both NULL = "to taste".
    quantityMin: numeric("quantity_min"),
    quantityMax: numeric("quantity_max"),
    quantityRaw: text("quantity_raw"),
    unit: text("unit").references(() => units.code),
    foodId: uuid("food_id").references(() => foods.id, {
      onDelete: "set null",
    }),
    prepNote: text("prep_note"),
    rawText: text("raw_text").notNull(),
    matchState: matchState("match_state").notNull().default("unmatched"),
  },
  (table) => [
    unique("ingredient_lines_recipe_id_position_unique").on(
      table.recipeId,
      table.position,
    ),
    index("ingredient_lines_food_id_idx").on(table.foodId),
  ],
);

export const steps = pgTable(
  "steps",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    recipeId: uuid("recipe_id")
      .notNull()
      .references(() => recipes.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    text: text("text").notNull(),
  },
  (table) => [
    unique("steps_recipe_id_position_unique").on(
      table.recipeId,
      table.position,
    ),
  ],
);

export const recipeImages = pgTable("recipe_images", {
  id: uuid("id").primaryKey().defaultRandom(),
  recipeId: uuid("recipe_id")
    .notNull()
    .references((): AnyPgColumn => recipes.id, { onDelete: "cascade" }),
  // FK to blobs(id), ADDed as a follow-up ALTER in migration 0004 (blobs
  // landed in breadcrumb-raz.7 after recipe_images existed in raz.5).
  blobId: uuid("blob_id")
    .notNull()
    .references(() => blobs.id),
  position: integer("position").notNull(),
});

export const tags = pgTable(
  "tags",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: citext("name").notNull().unique(),
    // casefold + trim + accent-fold (immutable_unaccent) at write time.
    normalisedName: text("normalised_name").notNull(),
  },
  (table) => [
    // The tag-resolution match key (raz.16, DESIGN §5): unique so two
    // concurrent creates of accent/case variants cannot race into duplicate
    // rows — the resolver selects by this, and the index backstops the race.
    uniqueIndex("tags_normalised_name_unique").on(table.normalisedName),
  ],
);

export const recipeTags = pgTable(
  "recipe_tags",
  {
    recipeId: uuid("recipe_id")
      .notNull()
      .references(() => recipes.id, { onDelete: "cascade" }),
    tagId: uuid("tag_id")
      .notNull()
      .references(() => tags.id, { onDelete: "cascade" }),
  },
  (table) => [primaryKey({ columns: [table.recipeId, table.tagId] })],
);

export const sources = pgTable(
  "sources",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // NULL: captured source content can exist before a recipe (import flow).
    recipeId: uuid("recipe_id").references(() => recipes.id, {
      onDelete: "cascade",
    }),
    kind: sourceKind("kind").notNull(),
    url: text("url"),
    normalisedUrl: text("normalised_url"),
    // FK to blobs(id), ADDed as a follow-up ALTER in migration 0004.
    blobId: uuid("blob_id").references(() => blobs.id),
    readerText: text("reader_text"),
    structuredData: jsonb("structured_data"),
    contentSha256: text("content_sha256"),
    capturedAt: timestamp("captured_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    // Backs URL dedupe (T6): web sources with a normalised URL are unique;
    // NULLs (image/video sources without a URL) are allowed to repeat.
    uniqueIndex("sources_normalised_url_unique")
      .on(table.normalisedUrl)
      .where(sql`${table.normalisedUrl} IS NOT NULL`),
  ],
);

export const comments = pgTable("comments", {
  id: uuid("id").primaryKey().defaultRandom(),
  recipeId: uuid("recipe_id")
    .notNull()
    .references(() => recipes.id, { onDelete: "cascade" }),
  // No onDelete: deleting a user who commented is a raz.10 admin decision
  // (reassign or block), not a silent cascade.
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id),
  body: text("body").notNull(),
  private: boolean("private").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
});

export type Recipe = typeof recipes.$inferSelect;
export type NewRecipe = typeof recipes.$inferInsert;
export type IngredientLine = typeof ingredientLines.$inferSelect;
export type NewIngredientLine = typeof ingredientLines.$inferInsert;
export type Step = typeof steps.$inferSelect;
export type NewStep = typeof steps.$inferInsert;
export type RecipeImage = typeof recipeImages.$inferSelect;
export type NewRecipeImage = typeof recipeImages.$inferInsert;
export type Tag = typeof tags.$inferSelect;
export type NewTag = typeof tags.$inferInsert;
export type RecipeTag = typeof recipeTags.$inferSelect;
export type NewRecipeTag = typeof recipeTags.$inferInsert;
export type Source = typeof sources.$inferSelect;
export type NewSource = typeof sources.$inferInsert;
export type Comment = typeof comments.$inferSelect;
export type NewComment = typeof comments.$inferInsert;
