import { useTranslation } from "react-i18next";
import { Utensils } from "lucide-react";

import { PlaceholderPage } from "@/shared/components/placeholder-page";

/** Food database screen lands with breadcrumb-raz.26. */
export function FoodsPage() {
  const { t } = useTranslation();
  return (
    <PlaceholderPage
      title={t("foods:title")}
      emptyTitle={t("foods:emptyTitle")}
      glyph={<Utensils size={22} />}
    >
      {t("foods:empty")}
    </PlaceholderPage>
  );
}
