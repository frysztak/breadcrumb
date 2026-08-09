import { ShieldCheck } from "lucide-react";

import { PlaceholderPage } from "@/shared/components/placeholder-page";

/** Admin console (users, tokens, jobs) lands with breadcrumb-raz.10 + raz.13. */
export function AdminPage() {
  return (
    <PlaceholderPage
      title="Admin"
      emptyTitle="Nothing to administer yet"
      glyph={<ShieldCheck size={22} />}
    >
      Users, API tokens, and the job queue land with later issues.
    </PlaceholderPage>
  );
}
