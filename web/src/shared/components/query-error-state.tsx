import { AlertTriangle } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/shared/components/ui/button";

export function QueryErrorState({
  onRetry,
  className = "",
}: {
  onRetry: () => unknown;
  className?: string;
}) {
  const { t } = useTranslation();
  return (
    <div
      role="alert"
      className={`flex min-h-48 flex-col items-center justify-center gap-3 rounded-xl border border-dashed bg-card p-6 text-center ${className}`}
    >
      <AlertTriangle className="size-6 text-destructive" />
      <p className="text-sm text-muted-foreground">{t("common:loadFailed")}</p>
      <Button type="button" variant="outline" onClick={() => void onRetry()}>
        {t("common:retry")}
      </Button>
    </div>
  );
}
