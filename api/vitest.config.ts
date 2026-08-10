import { defineConfig } from "vitest/config";

// breadcrumb-raz.27: coverage reporting on by default, deliberately NO
// threshold gate — a gate this early produces test theatre, not quality.
export default defineConfig({
  test: {
    coverage: {
      provider: "v8",
      reporter: ["text", "html"],
      include: ["src/**"],
      enabled: true,
    },
    // Pre-creates the shared testcontainers Ryuk reaper (tests/global-setup.ts)
    // before the parallel workers boot, so none of them race to create it and
    // hit the hardcoded 4s connect timeout ("Failed to connect to Reaper")
    // that flakes files and strands their containers.
    globalSetup: ["./tests/global-setup.ts"],
  },
});
