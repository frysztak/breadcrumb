import { useTranslation } from "react-i18next";
import { LibraryBig } from "lucide-react";

import { PlaceholderPage } from "@/shared/components/placeholder-page";

/** Collections CRUD lands with breadcrumb-raz.17. */
export function CollectionsPage() {
  const { t } = useTranslation();
  return (
    <PlaceholderPage
      title={t("collections:title")}
      emptyTitle={t("collections:emptyTitle")}
      glyph={<LibraryBig size={22} />}
    >
      {t("collections:empty")}
    </PlaceholderPage>
  );
}
