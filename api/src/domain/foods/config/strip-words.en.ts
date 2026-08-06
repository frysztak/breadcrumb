// English prep/modifier words stripped from food strings before matching
// (TECH_DESIGN T8 step 1). Tokens only; tune per language, keep conservative —
// stripping a word that IS part of a food name ("whole wheat") would corrupt
// the canonical key.
export const stripWordsEn = [
  "chopped",
  "diced",
  "fresh",
  "minced",
  "sliced",
  "peeled",
  "grated",
  "crushed",
  "dried",
  "frozen",
  "canned",
  "finely",
  "coarsely",
  "roughly",
  "freshly",
  "large",
  "small",
  "medium",
  "whole",
  "raw",
];
