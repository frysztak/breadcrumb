import { Settings } from "lucide-react";

import { PlaceholderPage } from "@/shared/components/placeholder-page";

/** Settings screen (i18n, units, account) lands with later issues. */
export function SettingsPage() {
  return (
    <PlaceholderPage
      title="Settings"
      emptyTitle="Nothing to configure yet"
      glyph={<Settings size={22} />}
    >
      Language, units, and account settings land with later issues.
    </PlaceholderPage>
  );
}
