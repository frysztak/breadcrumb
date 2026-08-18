// Importing this module registers every real task with the jobs registry
// (defineTask at module scope). Import it for its side effect in the worker
// entrypoint and any script that needs the task registry populated.
import "./noop.js";
import "./thumbnail.js";
import "./food-canonicalise.js";
import "./fetch.js";
import "./structure.js";
import "./vision-extract.js";
import "./translate.js";
import "./parse-ingredients.js";
import "./match-foods.js";
import "./suggest-tags.js";
import "./embed.js";
import "./dedupe.js";
import "./imports.js"; // remaining foundation pipeline stubs (raz.13)
