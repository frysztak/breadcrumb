import { defineConfig } from "vitest/config";

// breadcrumb-raz.27 #3: web workspace test pipeline. Feature-level tests
// (Testing Library, tRPC mock link) land with the web shell (raz.24); this
// config + the pipeline test in src/ prove `just test` covers the workspace.
export default defineConfig({});
