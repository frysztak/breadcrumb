import { useTranslation } from "react-i18next";
import { ChefHat } from "lucide-react";

import { PlaceholderPage } from "@/shared/components/placeholder-page";

/** Recipe detail + editor lands with breadcrumb-2dn.13. */
export function RecipePage() {
  const { t } = useTranslation();
  return (
    <PlaceholderPage
      title={t("recipe:title")}
      emptyTitle={t("recipe:emptyTitle")}
      glyph={<ChefHat size={22} />}
    >
      {t("recipe:empty")}
    </PlaceholderPage>
  );
}
