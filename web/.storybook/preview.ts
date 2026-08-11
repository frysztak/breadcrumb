import type { Preview } from "@storybook/react";

// Same self-hosted webfonts as the app (main.tsx).
import "@fontsource-variable/figtree/wght.css";
import "@fontsource-variable/newsreader/wght.css";
import "@fontsource-variable/newsreader/wght-italic.css";
import "@fontsource-variable/jetbrains-mono/wght.css";

import "../src/styles/app.css";
// Initialise the same i18next instance the app uses (side effect), so
// feature stories translate through capture:/settings:/… resources.
import "../src/i18n";

const preview: Preview = {
  parameters: {
    backgrounds: {
      default: "crumb",
      values: [{ name: "crumb", value: "var(--background)" }],
    },
  },
};

export default preview;
