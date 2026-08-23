import { fileURLToPath } from "node:url";

import babel from "@rolldown/plugin-babel";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import tailwindcss from "@tailwindcss/vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";

// breadcrumb-raz.24 — React shell. The @/ alias mirrors the task's
// `path alias @/ -> web/src`. React Compiler runs via the react plugin's
// reactCompilerPreset through @rolldown/plugin-babel (the plugin-react v6
// path — the compiler is no longer a plain babel option); the TanStack
// Router plugin generates src/routeTree.gen.ts (committed).
export default defineConfig(async ({ mode }) => ({
  plugins: [
    tanstackRouter({ target: "react", autoCodeSplitting: true }),
    react(),
    tailwindcss(),
    await babel({ presets: [reactCompilerPreset()] }),
    // PWA + OS share target (breadcrumb-2dn.15, TECH_DESIGN T11, UI_DESIGN
    // §8.2). injectManifest: the custom sw (src/sw.ts) adds the POST /share
    // fetch handler workbox's generateSW cannot express. Registration is
    // prompt-mode and owned by the app (features/pwa/update-toast.tsx via
    // virtual:pwa-register) — injectRegister:false so nothing double-registers.
    // Dev: devOptions stay disabled (no SW in dev — install/share testing
    // runs against the built app).
    ...(mode === "storybook"
      ? []
      : [
          VitePWA({
            strategies: "injectManifest",
            srcDir: "src",
            filename: "sw.ts",
            injectRegister: false,
            registerType: "prompt",
            manifestFilename: "manifest.webmanifest",
            manifest: {
              name: "Breadcrumb",
              short_name: "Breadcrumb",
              description:
                "Save recipes from anywhere and cook them — capture by share, link or photo.",
              // DS palette (styles/app.css): amber ribbon tile, warm dark canvas.
              theme_color: "#E9A23B",
              background_color: "#17130f",
              display: "standalone",
              start_url: "/",
              scope: "/",
              icons: [
                { src: "pwa-192x192.png", sizes: "192x192", type: "image/png" },
                { src: "pwa-512x512.png", sizes: "512x512", type: "image/png" },
                {
                  src: "maskable-512x512.png",
                  sizes: "512x512",
                  type: "image/png",
                  purpose: "maskable",
                },
              ],
              // The OS share sheet target: only exists once INSTALLED (iOS Safari
              // does not implement Web Share Target at all — documented in README
              // and the settings screen).
              share_target: {
                action: "/share",
                method: "POST",
                enctype: "multipart/form-data",
                params: {
                  title: "title",
                  text: "text",
                  url: "url",
                  files: [{ name: "files", accept: ["image/*"] }],
                },
              },
            },
            injectManifest: {
              // Storybook's generated manager runtime is 3.3 MiB; keep the app
              // shell limit above that while still bounding accidental precache.
              maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
              // App shell only: code, styles, fonts, icons, manifest. Recipe data
              // is NOT offline-cached in Phase 1 (state it, don't half-do it).
              globPatterns: [
                "**/*.{js,css,html}",
                "**/*.{svg,png,ico,woff2,webmanifest}",
              ],
            },
          }),
        ]),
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
