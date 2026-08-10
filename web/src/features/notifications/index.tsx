import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Bell } from "lucide-react";

import { PlaceholderPage } from "@/shared/components/placeholder-page";
import { useUiStore } from "@/shared/lib/ui-store";

/** Notification inbox lands with breadcrumb-raz.14 (event bus) + UI follow-up.
 * Viewing the screen resets the rail badge (incremented by the event stream
 * when notification events arrive). */
export function NotificationsPage() {
  const { t } = useTranslation();
  const clearUnread = useUiStore((s) => s.clearUnread);
  useEffect(() => {
    clearUnread();
  }, [clearUnread]);
  return (
    <PlaceholderPage
      title={t("common:notifications")}
      emptyTitle={t("common:notificationsEmptyTitle")}
      glyph={<Bell size={22} />}
    >
      {t("common:notificationsEmpty")}
    </PlaceholderPage>
  );
}
