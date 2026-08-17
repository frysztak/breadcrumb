import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useRegisterSW } from "virtual:pwa-register/react";

import { toast } from "@/shared/components/ui/toast";

/**
 * Update toast + service-worker registration (breadcrumb-2dn.15 #1).
 * registerType "prompt": a new deploy never silently swaps the app mid-cook.
 * When a new SW has installed and is waiting, this shows a toast whose
 * action calls updateServiceWorker() → SKIP_WAITING → reload, exactly the
 * acceptance criterion. The registration itself is owned here
 * (injectRegister: false in vite.config.ts — nothing else registers the SW).
 *
 * Mounted once in the root layout so it exists on every route, including
 * the signed-out /login and the share ack screen.
 */
export function PwaUpdate() {
  const { t } = useTranslation();
  const { needRefresh, updateServiceWorker } = useRegisterSW({});
  const [needRefreshValue] = needRefresh;

  useEffect(() => {
    if (!needRefreshValue) return;
    toast.add({
      // Fixed id: re-renders update the toast in place instead of stacking.
      id: "pwa-update",
      type: "info",
      title: t("common:updateAvailable"),
      description: t("common:updateHint"),
      timeout: 0, // stay until acted on — a mid-cook reload is a decision
      actionProps: {
        children: t("common:reload"),
        onClick: () => {
          void updateServiceWorker(true);
        },
      },
    });
  }, [needRefreshValue, t, updateServiceWorker]);

  return null;
}
