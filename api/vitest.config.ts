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
  },
});
