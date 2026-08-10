import { useTranslation } from "react-i18next";
import { Inbox } from "lucide-react";

import { PlaceholderPage } from "@/shared/components/placeholder-page";

/** Import inbox with live SSE updates lands with breadcrumb-2dn.11. */
export function ImportInboxPage() {
  const { t } = useTranslation();
  return (
    <PlaceholderPage
      title={t("inbox:title")}
      emptyTitle={t("inbox:emptyTitle")}
      glyph={<Inbox size={22} />}
    >
      {t("inbox:empty")}
    </PlaceholderPage>
  );
}
