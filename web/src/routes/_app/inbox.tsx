import { createFileRoute } from "@tanstack/react-router";

import { ImportInboxPage } from "@/features/import-inbox";

export const Route = createFileRoute("/_app/inbox")({
  component: ImportInboxPage,
});
