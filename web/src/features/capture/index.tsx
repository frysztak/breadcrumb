import { Plus } from "lucide-react";

import { PlaceholderPage } from "@/shared/components/placeholder-page";

/** Capture screen (URL / photos / text) lands with breadcrumb-2dn.10. */
export function CapturePage() {
  return (
    <PlaceholderPage
      title="Add recipe"
      emptyTitle="Capture is coming"
      glyph={<Plus size={22} />}
    >
      Paste a link, snap a photo, or write it out — the capture screen lands
      with its Phase 1 issue.
    </PlaceholderPage>
  );
}
