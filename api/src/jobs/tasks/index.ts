// Importing this module registers every real task with the jobs registry
// (defineTask at module scope). Import it for its side effect in the worker
// entrypoint and any script that needs the task registry populated.
import "./noop.js";
import "./food-canonicalise.js";
import "./fetch.js"; // the REAL imports.fetch task (2dn.2) — the others are stubs
import "./imports.js"; // import pipeline tasks (raz.13): one task per step
