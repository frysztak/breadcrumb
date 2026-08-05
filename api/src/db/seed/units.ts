// Closed unit set (TECH_DESIGN T4/T8; DESIGN §4; UI_DESIGN §5.1 "the unit
// picker is a closed set"). Single source of truth: the deterministic
// validation layer (api/src/domain/units) and the DB seed both consume this
// array, so a unit the table does not know is never stored as a unit — the
// LLM ingredient parser (T6) falls back to quantity_raw with a NULL unit.
//
// Code convention (breadcrumb-raz.18 decision): codes are ASCII; Polish codes
// are uniformly prefixed pl_ (pl_lyzka), English codes are bare (g, tbsp).
// English is the reference/international set and keeps the unprefixed names;
// uniform prefixing avoids PK collisions (g/kg/ml/l exist in both languages)
// and keeps codes self-documenting. display_name carries the diacritics for
// rendering. kind is the unit_kind enum; to_base is grams for mass,
// millilitres for volume, 1 for count.
import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";

import { units } from "../schema/foods.js";

export type UnitKind = "mass" | "volume" | "count";

export interface UnitSeedRow {
  code: string;
  language: string;
  kind: UnitKind;
  /** grams for mass, millilitres for volume, 1 for count */
  toBase: number;
  /** rendered label with diacritics */
  displayName: string;
}

export const UNIT_SEED: readonly UnitSeedRow[] = [
  // --- English (reference set, bare codes) ---
  { code: "g", language: "en", kind: "mass", toBase: 1, displayName: "gram" },
  {
    code: "kg",
    language: "en",
    kind: "mass",
    toBase: 1000,
    displayName: "kilogram",
  },
  {
    code: "oz",
    language: "en",
    kind: "mass",
    toBase: 28.3495,
    displayName: "ounce",
  },
  {
    code: "lb",
    language: "en",
    kind: "mass",
    toBase: 453.592,
    displayName: "pound",
  },
  {
    code: "ml",
    language: "en",
    kind: "volume",
    toBase: 1,
    displayName: "milliliter",
  },
  {
    code: "l",
    language: "en",
    kind: "volume",
    toBase: 1000,
    displayName: "liter",
  },
  {
    code: "tsp",
    language: "en",
    kind: "volume",
    toBase: 5,
    displayName: "teaspoon",
  },
  {
    code: "tbsp",
    language: "en",
    kind: "volume",
    toBase: 15,
    displayName: "tablespoon",
  },
  {
    code: "cup",
    language: "en",
    kind: "volume",
    toBase: 240,
    displayName: "cup",
  },
  {
    code: "fl_oz",
    language: "en",
    kind: "volume",
    toBase: 29.5735,
    displayName: "fluid ounce",
  },
  {
    code: "pinch",
    language: "en",
    kind: "volume",
    toBase: 0.31,
    displayName: "pinch",
  },
  {
    code: "piece",
    language: "en",
    kind: "count",
    toBase: 1,
    displayName: "piece",
  },
  {
    code: "clove",
    language: "en",
    kind: "count",
    toBase: 1,
    displayName: "clove",
  },
  {
    code: "slice",
    language: "en",
    kind: "count",
    toBase: 1,
    displayName: "slice",
  },
  { code: "can", language: "en", kind: "count", toBase: 1, displayName: "can" },
  {
    code: "package",
    language: "en",
    kind: "count",
    toBase: 1,
    displayName: "package",
  },
  {
    code: "bunch",
    language: "en",
    kind: "count",
    toBase: 1,
    displayName: "bunch",
  },

  // --- Polish (pl_ prefixed; g/kg/ml/l would collide with English codes) ---
  {
    code: "pl_g",
    language: "pl",
    kind: "mass",
    toBase: 1,
    displayName: "gram",
  },
  {
    code: "pl_dag",
    language: "pl",
    kind: "mass",
    toBase: 10,
    displayName: "dekagram",
  },
  {
    code: "pl_kg",
    language: "pl",
    kind: "mass",
    toBase: 1000,
    displayName: "kilogram",
  },
  {
    code: "pl_ml",
    language: "pl",
    kind: "volume",
    toBase: 1,
    displayName: "mililitr",
  },
  {
    code: "pl_l",
    language: "pl",
    kind: "volume",
    toBase: 1000,
    displayName: "litr",
  },
  {
    code: "pl_lyzeczka",
    language: "pl",
    kind: "volume",
    toBase: 5,
    displayName: "łyżeczka",
  },
  {
    code: "pl_lyzka",
    language: "pl",
    kind: "volume",
    toBase: 15,
    displayName: "łyżka",
  },
  {
    code: "pl_szklanka",
    language: "pl",
    kind: "volume",
    toBase: 250,
    displayName: "szklanka",
  },
  {
    code: "pl_szczypta",
    language: "pl",
    kind: "volume",
    toBase: 0.31,
    displayName: "szczypta",
  },
  {
    code: "pl_sztuka",
    language: "pl",
    kind: "count",
    toBase: 1,
    displayName: "sztuka",
  },
  {
    code: "pl_zabek",
    language: "pl",
    kind: "count",
    toBase: 1,
    displayName: "ząbek",
  },
  {
    code: "pl_plaster",
    language: "pl",
    kind: "count",
    toBase: 1,
    displayName: "plaster",
  },
  {
    code: "pl_puszka",
    language: "pl",
    kind: "count",
    toBase: 1,
    displayName: "puszka",
  },
  {
    code: "pl_opakowanie",
    language: "pl",
    kind: "count",
    toBase: 1,
    displayName: "opakowanie",
  },
  {
    code: "pl_peczek",
    language: "pl",
    kind: "count",
    toBase: 1,
    displayName: "pęczek",
  },
];

/**
 * Idempotent seed: upsert on code. Running `just db-seed` twice yields the
 * same row count; re-running after a seed edit refreshes values in place.
 */
export async function seedUnits<TSchema extends Record<string, unknown>>(
  target: NodePgDatabase<TSchema>,
): Promise<void> {
  await target
    .insert(units)
    // numeric columns carry text: stringify toBase for the insert; the seed
    // rows themselves stay numeric for the deterministic domain layer.
    .values(UNIT_SEED.map((u) => ({ ...u, toBase: String(u.toBase) })))
    .onConflictDoUpdate({
      target: units.code,
      set: {
        language: sql`excluded.language`,
        kind: sql`excluded.kind`,
        toBase: sql`excluded.to_base`,
        displayName: sql`excluded.display_name`,
      },
    });
}
