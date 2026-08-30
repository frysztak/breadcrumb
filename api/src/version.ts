import { createRequire } from "node:module";

// Read this package's version from its own manifest (dev/tsc modes). The
// Docker build compiles to a single executable with no package.json on disk,
// so fall back to the manifest value baked in at build time — the deploy
// pipeline can stamp VERSION when that matters.
let resolved = "0.1.0";
try {
  const require = createRequire(import.meta.url);
  const pkg = require("../package.json") as { version?: string };
  resolved = pkg.version ?? resolved;
} catch {
  // no manifest at runtime (bun build --compile) — keep the baked-in value
}

export const version = resolved;
