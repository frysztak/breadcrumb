// Every pgEnum in the project lives here (raz.4 rule: pgEnum, not text
// checks). Food-layer enums from TECH_DESIGN T4/T8; auth enums land with
// breadcrumb-raz.4.
import { pgEnum } from "drizzle-orm/pg-core";

export const scalingClass = pgEnum("scaling_class", ["bulk", "seasoning"]);

export const foodDataState = pgEnum("food_data_state", [
  "complete",
  "partial",
  "missing",
]);

export const aliasSource = pgEnum("alias_source", ["llm", "user", "merge"]);

export const measureKind = pgEnum("measure_kind", ["package", "piece"]);

export const unitKind = pgEnum("unit_kind", ["mass", "volume", "count"]);
