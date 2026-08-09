import { fileURLToPath } from "node:url";

import babel from "@rolldown/plugin-babel";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import tailwindcss from "@tailwindcss/vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// breadcrumb-raz.24 — React shell. The @/ alias mirrors the task's
// `path alias @/ -> web/src`. React Compiler runs via the react plugin's
// reactCompilerPreset through @rolldown/plugin-babel (the plugin-react v6
// path — the compiler is no longer a plain babel option); the TanStack
// Router plugin generates src/routeTree.gen.ts (committed).
export default defineConfig(async () => ({
  plugins: [
    tanstackRouter({ target: "react", autoCodeSplitting: false }),
    react(),
    tailwindcss(),
    await babel({ presets: [reactCompilerPreset()] }),
  ],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  server: {
    port: 5173,
    // The Fastify dev proxy targets a fixed WEB_DEV_URL (default :5173); a
    // silent port fallback would break every non-/trpc request at :3000 with
    // no obvious cause — fail loudly instead.
    strictPort: true,
  },
}));
