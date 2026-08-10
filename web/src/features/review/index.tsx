import { useTranslation } from "react-i18next";
import { ScanSearch } from "lucide-react";

import { PlaceholderPage } from "@/shared/components/placeholder-page";

/** Review screen (extraction pane) lands with later issues. */
export function ReviewPage() {
  const { t } = useTranslation();
  return (
    <PlaceholderPage
      title={t("review:title")}
      emptyTitle={t("review:emptyTitle")}
      glyph={<ScanSearch size={22} />}
    >
      {t("review:empty")}
    </PlaceholderPage>
  );
}
