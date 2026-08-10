import { useTranslation } from "react-i18next";
import { ShieldCheck } from "lucide-react";

import { PlaceholderPage } from "@/shared/components/placeholder-page";

/** Admin console (users, tokens, jobs) lands with breadcrumb-raz.10 + raz.13. */
export function AdminPage() {
  const { t } = useTranslation();
  return (
    <PlaceholderPage
      title={t("admin:title")}
      emptyTitle={t("admin:emptyTitle")}
      glyph={<ShieldCheck size={22} />}
    >
      {t("admin:empty")}
    </PlaceholderPage>
  );
}
