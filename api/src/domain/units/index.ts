// Deterministic unit validation layer (TECH_DESIGN T6/T8, breadcrumb-raz.18).
// The LLM ingredient parser's output is checked against the closed unit set:
// a unit the table does not know is not stored as a unit — the line falls
// back to quantity_raw with a NULL unit (resolveUnit returns null).
//
// Pure module: consumes the static UNIT_SEED (the same data the DB seed
// writes), never touches the database, so it is safe to call from the
// worker/parser path and from unit tests without a DB.
import { UNIT_SEED, type UnitSeedRow } from "../../db/seed/units.js";

export type { UnitKind, UnitSeedRow } from "../../db/seed/units.js";

const BY_CODE = new Map<string, UnitSeedRow>(UNIT_SEED.map((u) => [u.code, u]));

const BY_LANGUAGE = new Map<string, UnitSeedRow[]>();
for (const u of UNIT_SEED) {
  const rows = BY_LANGUAGE.get(u.language) ?? [];
  rows.push(u);
  BY_LANGUAGE.set(u.language, rows);
}

/**
 * Hardcoded alias map: every surface form the parser can emit for a code.
 * Polish inflection is listed explicitly per case (nominative/genitive/
 * accusative/instrumental as they appear in recipes); ASCII transliterations
 * are included so resolveUnit("lyzka", "pl") and resolveUnit("łyżek", "pl")
 * resolve to the same code. Keys are codes; values are match targets.
 */
const ALIASES: Readonly<Record<string, readonly string[]>> = {
  // --- English ---
  g: ["gram", "grams", "gr"],
  kg: ["kilogram", "kilograms", "kilo", "kilos"],
  oz: ["ounce", "ounces"],
  lb: ["pound", "pounds", "lbs"],
  ml: ["milliliter", "milliliters", "millilitre", "millilitres"],
  l: ["liter", "liters", "litre", "litres"],
  tsp: ["teaspoon", "teaspoons"],
  tbsp: ["tablespoon", "tablespoons", "tbs"],
  cup: ["cups"],
  fl_oz: ["fluid ounce", "fluid ounces", "fl oz", "floz"],
  pinch: ["pinches"],
  piece: ["pieces", "pc", "pcs"],
  clove: ["cloves"],
  slice: ["slices"],
  can: ["cans"],
  package: ["packages", "pkg", "pkgs"],
  bunch: ["bunches"],

  // --- Polish ---
  // Metric abbreviations are the dominant written form in Polish recipes
  // ("500 g", "1 kg", "200 ml", "1 l") — the parser's unitRaw is the
  // as-written unit, so the abbreviations must resolve (2dn.6 review #2).
  pl_g: ["gram", "gramy", "gramów", "g"],
  pl_dag: ["dag", "dekagram", "dekagramy", "dekagramów"],
  pl_kg: ["kilogram", "kilogramy", "kilogramów", "kilo", "kg"],
  pl_ml: ["mililitr", "mililitry", "mililitrów", "ml"],
  pl_l: ["litr", "litry", "litrów", "l"],
  pl_lyzeczka: [
    "lyzeczka",
    "łyżeczka",
    "łyżeczki",
    "łyżeczek",
    "łyżeczkę",
    "łyżeczką",
    "łyżeczce",
  ],
  pl_lyzka: ["lyzka", "łyżka", "łyżki", "łyżek", "łyżkę", "łyżką", "łyżce"],
  pl_szklanka: [
    "szklanka",
    "szklanki",
    "szklanek",
    "szklankę",
    "szklanką",
    "szklance",
  ],
  pl_szczypta: ["szczypta", "szczypty", "szczyptę", "szczyptą", "szczypte"],
  pl_sztuka: ["sztuka", "sztuki", "sztuk", "sztukę", "sztuką", "sztuce"],
  pl_zabek: ["zabek", "ząbek", "ząbki", "ząbków", "ząbkiem", "ząbku"],
  pl_plaster: ["plaster", "plastry", "plastrów", "plastrem", "plastrze"],
  pl_puszka: ["puszka", "puszki", "puszek", "puszkę", "puszką", "puszce"],
  pl_opakowanie: [
    "opakowanie",
    "opakowania",
    "opakowań",
    "opakowaniem",
    "opakowaniu",
  ],
  pl_peczek: ["peczek", "pęczek", "pęczki", "pęczków", "pęczkiem", "pęczku"],
};

/** Trim, lowercase, collapse whitespace, strip trailing dots ("tbsp." -> "tbsp"). */
function normalize(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, " ").replace(/\.+$/, "");
}

/**
 * Match a raw unit string from the LLM parser against the closed set for one
 * language, in order: code, display_name, hardcoded alias map. Returns the
 * canonical unit code, or null when the table does not know the unit (the
 * caller then stores quantity_raw with a NULL unit instead of failing).
 */
export function resolveUnit(raw: string, language: string): string | null {
  const norm = normalize(raw);
  if (norm.length === 0) return null;
  const rows = BY_LANGUAGE.get(language);
  if (!rows) return null;

  for (const u of rows) {
    if (u.code === norm) return u.code;
  }
  for (const u of rows) {
    if (u.displayName.toLowerCase() === norm) return u.code;
  }
  for (const u of rows) {
    const aliases = ALIASES[u.code];
    if (aliases && aliases.includes(norm)) return u.code;
  }
  return null;
}

/** Look up a unit row by code (any language). */
export function getUnit(code: string): UnitSeedRow | null {
  return BY_CODE.get(code) ?? null;
}

/**
 * Convert a quantity between two codes of the same kind. Cross-kind
 * conversion (volume -> mass) throws: it needs per-food densities, which are
 * Phase 3 work via the food_measures table.
 */
export function convert(
  quantity: number,
  fromCode: string,
  toCode: string,
): number {
  const from = BY_CODE.get(fromCode);
  if (!from) throw new Error(`Unknown unit code: ${fromCode}`);
  const to = BY_CODE.get(toCode);
  if (!to) throw new Error(`Unknown unit code: ${toCode}`);
  if (from.kind !== to.kind) {
    throw new Error(
      `Cannot convert ${fromCode} (${from.kind}) to ${toCode} (${to.kind}): ` +
        "cross-kind conversion is Phase 3 work via food_measures.",
    );
  }
  return (quantity * from.toBase) / to.toBase;
}

/** Convert a quantity to the kind's base unit (grams / millilitres / count). */
export function toBase(quantity: number, code: string): number {
  const unit = BY_CODE.get(code);
  if (!unit) throw new Error(`Unknown unit code: ${code}`);
  return quantity * unit.toBase;
}
