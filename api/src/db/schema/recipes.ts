// Recipe domain tables (TECH_DESIGN T4): recipes, ingredient_lines, steps,
// recipe_images, tags, recipe_tags, sources, comments. Mirrors the SQL sketch
// one-to-one. blob_id FKs on recipe_images/sources were unconstrained in raz.5
// (blobs did not exist yet); the references() below are emitted as follow-up
// ALTERs in migration 0004 (breadcrumb-raz.7).
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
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
// Circular reference (import_jobs -> recipes): the column reference below is
// lazy ((): AnyPgColumn => importJobs.id), so the ESM cycle is safe — the
// callback runs at SQL-generation time, long after both modules evaluated.
import { importJobs } from "./pipeline.js";

export const recipes = pgTable(
  "recipes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    title: text("title").notNull(),
    // ISO 639-1; NULL is legal (manual entry before the import pipeline sets
    // a language).
    language: text("language"),
    // Free-form source wording is valid (e.g. "8 - 10 kotletów").
    servings: text("servings"),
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
    // Optional named section heading (2dn.23), e.g. "Ingredients (sauce)".
    // NULL = ungrouped line, rendered with no heading. A group is a
    // CONTIGUOUS run of equal section over position order; two non-adjacent
    // runs with the same heading are two groups (never deduped/merged).
    // Normalised on write (trim, collapse inner whitespace, "" -> NULL,
    // max 200 chars). Existing rows stay NULL — no backfill.
    section: text("section"),
    // max NULL = single value; both NULL = "to taste".
    quantityMin: numeric("quantity_min"),
    quantityMax: numeric("quantity_max"),
    quantityRaw: text("quantity_raw"),
    unit: text("unit").references(() => units.code),
    // The parser's food string (quantity/unit/prep note removed), written by
    // the parse_ingredients step (2dn.6) and consumed by match_foods (2dn.7)
    // as matchFood()'s rawFoodString. NULL = the line could not be parsed
    // (unmatched); rawText stays the provenance either way.
    foodText: text("food_text"),
    foodId: uuid("food_id").references(() => foods.id, {
      onDelete: "set null",
    }),
    prepNote: text("prep_note"),
    rawText: text("raw_text").notNull(),
    matchState: matchState("match_state").notNull().default("unmatched"),
    // Top near-candidate foods computed by match_foods (2dn.22), rendered as
    // click-to-attach chips on the review screen. NULL = no suggestion data
    // (line matched, or the parser never produced a food string).
    candidateFoodIds: uuid("candidate_food_ids").array(),
    // LLM-generated canonical food NAMES for lines with zero near candidates
    // (breadcrumb-81n): click-to-create chips pre-filled for foods.create.
    // Generated in the same batched call as disambiguation, persisted at
    // match_foods time — the review screen costs zero model calls per open.
    candidateFoodNames: text("candidate_food_names").array(),
  },
  (table) => [
    unique("ingredient_lines_recipe_id_position_unique").on(
      table.recipeId,
      table.position,
    ),
    index("ingredient_lines_food_id_idx").on(table.foodId),
    // The 200-char cap is the storage backstop behind the two write paths
    // (CRUD rejects, persist-draft truncates — see normaliseSection).
    check(
      "ingredient_lines_section_length_check",
      sql`char_length(${table.section}) <= 200`,
    ),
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
    // Optional named section heading (2dn.23), e.g. "Preparation (topping)".
    // Same model as ingredient_lines.section: NULL = ungrouped; a group is a
    // contiguous run of equal section over position order. Normalised on
    // write; existing rows stay NULL — no backfill.
    section: text("section"),
    text: text("text").notNull(),
  },
  (table) => [
    unique("steps_recipe_id_position_unique").on(
      table.recipeId,
      table.position,
    ),
    // Same storage backstop as ingredient_lines.section.
    check(
      "steps_section_length_check",
      sql`char_length(${table.section}) <= 200`,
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
    // The import job whose fetch step created this row (2dn.2). SET NULL,
    // never cascade: once the structure step links the row to a recipe, the
    // source is provenance and must survive its import job's deletion
    // (import_jobs cascade-delete with the user; user deletion itself is
    // unsupported today — admin disables instead — but the linkage must be
    // safe when it lands). Same rule as import_jobs.recipe_id's set null.
    importJobId: uuid("import_job_id").references(
      (): AnyPgColumn => importJobs.id,
      { onDelete: "set null" },
    ),
    url: text("url"),
    normalisedUrl: text("normalised_url"),
    // FK to blobs(id), ADDed as a follow-up ALTER in migration 0004.
    blobId: uuid("blob_id").references(() => blobs.id),
    readerText: text("reader_text"),
    // The RAW recipe node as found on the page (JSON-LD or microdata) — kept
    // so re-extraction after a prompt change needs no re-fetch, and it is
    // the eval corpus's input (T4 note, T13).
    structuredData: jsonb("structured_data"),
    // The deterministically mapped draft for the jsonld_clean path (2dn.2):
    // retained for image discovery, provenance, and older source rows; raw
    // structured data still goes through the structure LLM.
    mappedData: jsonb("mapped_data"),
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

/**
 * Image URLs found on a recipe page and downloaded into the blob store by
 * the fetch step (2dn.2 step 5). Kept separate from sources.blob_id (which
 * is the page's OWN media for image/video captures): a web source can carry
 * several images, and they are attached as recipe_images once the recipe
 * row exists (the structure step owns that, 2dn.4).
 */
export const sourceImages = pgTable(
  "source_images",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sourceId: uuid("source_id")
      .notNull()
      .references(() => sources.id, { onDelete: "cascade" }),
    blobId: uuid("blob_id")
      .notNull()
      .references(() => blobs.id),
    // The page URL the image came from (provenance/debug only).
    url: text("url"),
    position: integer("position").notNull(),
  },
  (table) => [
    unique("source_images_source_id_position_unique").on(
      table.sourceId,
      table.position,
    ),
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
export type SourceImage = typeof sourceImages.$inferSelect;
export type NewSourceImage = typeof sourceImages.$inferInsert;
export type Comment = typeof comments.$inferSelect;
export type NewComment = typeof comments.$inferInsert;
