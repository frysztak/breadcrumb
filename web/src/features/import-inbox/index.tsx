import { Inbox } from "lucide-react";

import { PlaceholderPage } from "@/shared/components/placeholder-page";

/** Import inbox with live SSE updates lands with breadcrumb-2dn.11. */
export function ImportInboxPage() {
  return (
    <PlaceholderPage
      title="Import inbox"
      emptyTitle="Nothing in flight"
      glyph={<Inbox size={22} />}
    >
      Everything you have thrown at the server has landed and been looked at.
    </PlaceholderPage>
  );
}
