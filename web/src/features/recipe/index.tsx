import { ChefHat } from "lucide-react";

import { PlaceholderPage } from "@/shared/components/placeholder-page";

/** Recipe detail + editor lands with breadcrumb-2dn.13. */
export function RecipePage() {
  return (
    <PlaceholderPage
      title="Recipe"
      emptyTitle="Nothing here yet"
      glyph={<ChefHat size={22} />}
    >
      Detail view, full editor, and print layout are coming.
    </PlaceholderPage>
  );
}
