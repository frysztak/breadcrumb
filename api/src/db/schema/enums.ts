// Every pgEnum in the project lives here (raz.4 rule: pgEnum, not text
// checks). Food-layer enums from TECH_DESIGN T4/T8; auth enums from T4.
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

export const unitPref = pgEnum("unit_pref", ["metric", "imperial"]);

export const userRole = pgEnum("user_role", ["admin", "user"]);

// API tokens are capture-only for now (TECH_DESIGN T10, extension path);
// wider scopes can be appended without a migration.
export const apiTokenScope = pgEnum("api_token_scope", ["capture"]);

export const recipeState = pgEnum("recipe_state", ["draft", "reviewed"]);

export const matchState = pgEnum("match_state", [
  "matched",
  "unmatched",
  "ambiguous",
]);

export const sourceKind = pgEnum("source_kind", ["web", "image", "video"]);

export const importInputKind = pgEnum("import_input_kind", [
  "url",
  "image",
  "text",
  "video",
]);

export const importStatus = pgEnum("import_status", [
  "queued",
  "running",
  "needs_review",
  "failed",
  "done",
  // Terminal URL-only dedupe result. recipe_id points at the existing copy.
  "duplicate",
]);

// The fetch step's extraction outcome (2dn.2 step 3), recorded on the job
// for the eval harness's attribution (2dn.17, T13). NULL for non-url
// captures (text/image/video never run the web fetch path).
export const extractionPath = pgEnum("extraction_path", [
  "jsonld_clean",
  "jsonld_ragged",
  "reader_text",
]);

export const collectionKind = pgEnum("collection_kind", ["manual", "smart"]);
