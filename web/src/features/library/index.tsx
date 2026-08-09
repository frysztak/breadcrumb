import { BookOpenText } from "lucide-react";

import { PlaceholderPage } from "@/shared/components/placeholder-page";

/** Library grid lands with breadcrumb-2dn.14. */
export function LibraryPage() {
  return (
    <PlaceholderPage
      title="All recipes"
      emptyTitle="Nothing on this shelf yet"
      glyph={<BookOpenText size={22} />}
    >
      Paste a link, snap a photo of a book page, or write it out — capture is
      coming.
    </PlaceholderPage>
  );
}
