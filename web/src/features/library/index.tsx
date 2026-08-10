import { useTranslation } from "react-i18next";
import { BookOpenText } from "lucide-react";

import { PlaceholderPage } from "@/shared/components/placeholder-page";

/** Library grid lands with breadcrumb-2dn.14. */
export function LibraryPage() {
  const { t } = useTranslation();
  return (
    <PlaceholderPage
      title={t("library:title")}
      emptyTitle={t("library:emptyTitle")}
      glyph={<BookOpenText size={22} />}
    >
      {t("library:empty")}
    </PlaceholderPage>
  );
}
