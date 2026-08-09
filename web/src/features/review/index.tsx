import { ScanSearch } from "lucide-react";

import { PlaceholderPage } from "@/shared/components/placeholder-page";

/** Review screen (extraction pane) lands with later issues. */
export function ReviewPage() {
  return (
    <PlaceholderPage
      title="Review"
      emptyTitle="Nothing to review"
      glyph={<ScanSearch size={22} />}
    >
      Check what the extractor got right before it lands in your library.
    </PlaceholderPage>
  );
}
