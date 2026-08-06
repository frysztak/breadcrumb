// Food layer + closed unit table (TECH_DESIGN T4, T8). Mirrors the SQL sketch
// one-to-one. Food tables are created now; food_nutrition and food_measures are
// only WRITTEN in Phase 3 but exist so merge (T8) can be built once.
import { sql } from "drizzle-orm";
import {
  index,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

import { citext, halfvec } from "../types.js";
import {
  aliasSource,
  foodDataState,
  measureKind,
  scalingClass,
  unitKind,
} from "./enums.js";

export const foods = pgTable(
  "foods",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Match key IN THE FOOD'S OWN LANGUAGE, not English (T8).
    canonicalKey: citext("canonical_key").notNull(),
    // Scopes all matching (T8): key is unique within a language, not globally.
    language: text("language").notNull(),
    // Dictionary form, own language; the only rendered name.
    displayName: text("display_name").notNull(),
    scalingClass: scalingClass("scaling_class").notNull().default("bulk"),
    dataState: foodDataState("data_state").notNull().default("missing"),
    embedding: halfvec("embedding", { dimensions: 1024 }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (table) => [
    unique("foods_canonical_key_language_unique").on(
      table.canonicalKey,
      table.language,
    ),
    // T8 step 3: fuzzy match on the rendered name and the canonical key.
    index("foods_canonical_key_trgm_idx").using(
      "gin",
      sql`${table.canonicalKey} gin_trgm_ops`,
    ),
    index("foods_display_name_trgm_idx").using(
      "gin",
      sql`${table.displayName} gin_trgm_ops`,
    ),
    // Vector index override (issue notes): vchordrq, not HNSW. Same build
    // options as the T15.3 proof (customtypes.test.ts).
    index("foods_embedding_vchordrq_idx")
      .using("vchordrq", sql`${table.embedding} halfvec_cosine_ops`)
      .with({ options: "'residual_quantization = true'" }),
  ],
);

// Match target only, NEVER rendered in UI (T8 step 2, merge).
export const foodAliases = pgTable(
  "food_aliases",
  {
    foodId: uuid("food_id")
      .notNull()
      .references(() => foods.id, { onDelete: "cascade" }),
    name: citext("name").notNull(),
    source: aliasSource("source").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.foodId, table.name] }),
    index("food_aliases_name_trgm_idx").using(
      "gin",
      sql`${table.name} gin_trgm_ops`,
    ),
  ],
);

export const foodNutrition = pgTable(
  "food_nutrition",
  {
    foodId: uuid("food_id")
      .notNull()
      .references(() => foods.id, { onDelete: "cascade" }),
    source: text("source").notNull(),
    per100: numeric("per_100").notNull().default("100"),
    kcal: numeric("kcal"),
    fat: numeric("fat"),
    saturates: numeric("saturates"),
    carbs: numeric("carbs"),
    sugars: numeric("sugars"),
    fibre: numeric("fibre"),
    protein: numeric("protein"),
    salt: numeric("salt"),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }),
  },
  (table) => [primaryKey({ columns: [table.foodId, table.source] })],
);

export const foodMeasures = pgTable("food_measures", {
  id: uuid("id").primaryKey().defaultRandom(),
  foodId: uuid("food_id")
    .notNull()
    .references(() => foods.id, { onDelete: "cascade" }),
  kind: measureKind("kind").notNull(),
  label: text("label").notNull(),
  grams: numeric("grams").notNull(),
  source: text("source").notNull(),
});

// CLOSED SET, config rows. Replaces pint. Seeded by a separate task
// (breadcrumb-raz.18). to_base: to grams for mass, to millilitres for volume,
// 1 for count.
export const units = pgTable("units", {
  code: text("code").primaryKey(),
  language: text("language").notNull(),
  kind: unitKind("kind").notNull(),
  toBase: numeric("to_base").notNull(),
  displayName: text("display_name").notNull(),
});
