// Importing this module registers every real task with the jobs registry
// (defineTask at module scope). Import it for its side effect in the API's
// job runner and any script that needs the task registry populated.
import "./noop.js";
import "./thumbnail.js";
import "./food-canonicalise.js";
import "./fetch.js";
import "./video-fetch.js";
import "./transcribe.js";
import "./structure.js";
import "./vision-extract.js";
import "./translate.js";
import "./parse-ingredients.js";
import "./match-foods.js";
import "./suggest-tags.js";
import "./embed.js";
import "./dedupe.js";
import "./imports.js"; // remaining foundation pipeline stubs (raz.13)
