import { Utensils } from "lucide-react";

import { PlaceholderPage } from "@/shared/components/placeholder-page";

/** Food database screen lands with breadcrumb-raz.26. */
export function FoodsPage() {
  return (
    <PlaceholderPage
      title="Foods"
      emptyTitle="The pantry is bare"
      glyph={<Utensils size={22} />}
    >
      Foods, aliases, and units will show up here as your imports land.
    </PlaceholderPage>
  );
}
