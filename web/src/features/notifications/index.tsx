import * as React from "react";
import { useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Bell } from "lucide-react";

import { api } from "@/trpc/client";
import { queryClient } from "@/shared/lib/query-client";
import { PlaceholderPage } from "@/shared/components/placeholder-page";

/** Notification inbox lands with breadcrumb-raz.14 (event bus) + UI follow-up.
 * Opening it acknowledges the current notification set server-side, so the
 * rail count stays correct in every tab instead of only looking cleared. */
export function NotificationsPage() {
  const { t } = useTranslation();
  const { mutate: markAllRead } = useMutation(
    api.notifications.markAllRead.mutationOptions({
      onSuccess: () =>
        queryClient.invalidateQueries(api.notifications.pathFilter()),
    }),
  );

  const acknowledgedOnEntry = React.useRef(false);
  React.useEffect(() => {
    // Route entry owns acknowledgement; the ref prevents Strict Mode's
    // effect replay from sending the mutation twice.
    if (acknowledgedOnEntry.current) return;
    acknowledgedOnEntry.current = true;
    markAllRead();
  }, [markAllRead]);
  return (
    <>
      <title>{t("common:notifications")}</title>
      <PlaceholderPage
        title={t("common:notifications")}
        emptyTitle={t("common:notificationsEmptyTitle")}
        glyph={<Bell size={22} />}
      >
        {t("common:notificationsEmpty")}
      </PlaceholderPage>
    </>
  );
}
