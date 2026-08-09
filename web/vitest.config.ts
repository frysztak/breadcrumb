import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

// Standalone (does not load vite.config.ts — the TanStack Router / React
// Compiler plugins are dev-server concerns). Alias mirrors vite.config.ts so
// tests resolve @/ imports.
export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    css: false,
  },
});
