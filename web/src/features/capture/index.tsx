import { useTranslation } from "react-i18next";
import { Plus } from "lucide-react";

import { PlaceholderPage } from "@/shared/components/placeholder-page";

/** Capture screen (URL / photos / text) lands with breadcrumb-2dn.10. */
export function CapturePage() {
  const { t } = useTranslation();
  return (
    <PlaceholderPage
      title={t("capture:title")}
      emptyTitle={t("capture:emptyTitle")}
      glyph={<Plus size={22} />}
    >
      {t("capture:empty")}
    </PlaceholderPage>
  );
}
