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
  const markAllRead = useMutation(
    api.notifications.markAllRead.mutationOptions({
      onSuccess: () =>
        queryClient.invalidateQueries(api.notifications.pathFilter()),
    }),
  );

  React.useEffect(() => {
    markAllRead.mutate();
  }, [markAllRead.mutate]);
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
