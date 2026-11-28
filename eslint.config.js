import js from "@eslint/js";
import tseslint from "typescript-eslint";
import prettier from "eslint-config-prettier";
import i18next from "eslint-plugin-i18next";
import reactHooks from "eslint-plugin-react-hooks";

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "web/dist/**",
      "web/.vite/**",
      ".beads/**",
      ".venv/**",
      "specs/**",
      "web/src/styles/ds/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    ...reactHooks.configs.flat["recommended-latest"],
    files: ["web/src/**/*.{ts,tsx}"],
  },
  {
    // dnd-kit and TanStack's table/virtualizer expose callback refs and
    // imperative handles as part of their identity contracts.
    files: [
      "web/src/features/recipe/**/*.{ts,tsx}",
      "web/src/features/foods/foods-table.tsx",
      "web/src/features/library/library-grid.tsx",
    ],
    rules: {
      "react-hooks/incompatible-library": "off",
      "react-hooks/refs": "off",
    },
  },
  // breadcrumb-raz.25: no hardcoded user-facing strings in feature code.
  // jsx-text-only flags plain JSX text (not attributes/templates); the web
  // lint script runs --max-warnings 0, so a warning here fails the gate.
  {
    files: ["web/src/features/**/*.{ts,tsx}"],
    plugins: { i18next },
    rules: {
      "i18next/no-literal-string": [
        "warn",
        {
          // jsx-text-only default: plain JSX text, not attributes/templates.
          // The plugin's words.exclude REPLACES the defaults when given, so
          // the stock regexes are repeated here; "Breadcrumb" is the product
          // wordmark — brand names are never translated (convention, §7).
          words: {
            exclude: ["Breadcrumb", "[0-9!-/:-@[-`{-~]+", "[A-Z_-]+"],
          },
        },
      ],
    },
  },
  // Formatting is bun fmt's job (bunfig.toml [fmt]); this turns off the
  // stylistic ESLint rules that would fight any formatter. The package name
  // is historical — it does not need Prettier installed.
  prettier,
);
