import { useTranslation } from "react-i18next";

import { useOnline } from "@/features/pwa/use-online";

/**
 * Honest offline banner (DESIGN §8): the precached shell renders without a
 * connection, but recipe data is online-only in Phase 1 — say so instead of
 * letting queries fail silently. Rendered at the top of the app content area.
 */
export function OfflineBanner() {
  const { t } = useTranslation();
  const online = useOnline();
  if (online) return null;
  return (
    <div
      role="status"
      className="flex items-center justify-center border-b border-(--crumb-750) bg-(--crumb-800) px-4 py-2 text-center text-xs text-(--crumb-200)"
    >
      {t("common:offline")}
    </div>
  );
}
