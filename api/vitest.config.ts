import { defineConfig } from "vitest/config";

// breadcrumb-raz.27: coverage reporting on by default, deliberately NO
// threshold gate — a gate this early produces test theatre, not quality.
// setupFiles: testcontainers shims (os.userInfo fallback for passwd-less
// hosts) run in every worker before the first import — see setup-env.ts.
// test.env: config.ts parses env at module load and DATABASE_URL is the one
// var without a default, so even pure unit tests need a syntactically valid
// URL. DB tests NEVER see it — the harness overwrites process.env.DATABASE_URL
// with the container URI before any src module is imported (harness/db.ts).
export default defineConfig({
  test: {
    setupFiles: ["./tests/setup-env.ts"],
    env: {
      DATABASE_URL: "postgres://test:test@localhost:5432/test",
    },
    coverage: {
      provider: "v8",
      reporter: ["text", "html"],
      // Source files only: coverage-v8 5 parses everything include matches,
      // and the .sql migrations under src/db/migrations are not JS.
      include: ["src/**/*.ts"],
      enabled: true,
    },
    // Pre-creates the shared testcontainers Ryuk reaper (tests/global-setup.ts)
    // before the parallel workers boot, so none of them race to create it and
    // hit the hardcoded 4s connect timeout ("Failed to connect to Reaper")
    // that flakes files and strands their containers.
    globalSetup: ["./tests/global-setup.ts"],
  },
});
