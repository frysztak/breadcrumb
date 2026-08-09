import { LibraryBig } from "lucide-react";

import { PlaceholderPage } from "@/shared/components/placeholder-page";

/** Collections CRUD lands with breadcrumb-raz.17. */
export function CollectionsPage() {
  return (
    <PlaceholderPage
      title="Collections"
      emptyTitle="No shelves yet"
      glyph={<LibraryBig size={22} />}
    >
      Weeknights, baking, Nan&apos;s book — your collections will live here.
    </PlaceholderPage>
  );
}
