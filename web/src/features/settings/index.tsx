import { useTranslation } from "react-i18next";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronsUpDown } from "lucide-react";
import type { UiLanguage } from "@breadcrumb/api";

import { api } from "@/trpc/client";
import { useAuth } from "@/features/auth/use-auth";
import { applyUiLanguage, normalizeLanguage, UI_LANGUAGES } from "@/i18n";
import { formatDateTime } from "@/i18n/format";
import { Button } from "@/shared/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/shared/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/shared/components/ui/dropdown-menu";
import { Separator } from "@/shared/components/ui/separator";

/** Each language in its own native name — never translated (convention,
 * DESIGN §7). Mirrors UI_LANGUAGES order. */
const LANGUAGE_NAMES: Record<UiLanguage, string> = {
  en: "English",
  pl: "Polski",
};

/** Settings (raz.25): language switcher persisted to users.ui_language (the
 * cross-device source of truth) plus account summary. Units preference UI
 * lands with the units work; unitPref here renders read-only. */
export function SettingsPage() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const queryClient = useQueryClient();

  const setLanguage = useMutation(
    api.auth.setUiLanguage.mutationOptions({
      onSuccess: (updated) => {
        // Client half: switch the running instance + local cache; the row is
        // already persisted server-side (cross-device).
        applyUiLanguage(normalizeLanguage(updated.uiLanguage));
        queryClient.setQueryData(api.auth.me.queryKey(), updated);
      },
    }),
  );

  const language = normalizeLanguage(user?.uiLanguage);

  return (
    <div className="mx-auto max-w-(--content-max) px-6 pt-8">
      <h1 className="font-display text-3xl font-medium tracking-tight text-foreground">
        {t("settings:title")}
      </h1>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>{t("settings:language")}</CardTitle>
          <CardDescription>{t("settings:languageHint")}</CardDescription>
        </CardHeader>
        <CardContent>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button variant="outline" className="w-44 justify-between">
                  {LANGUAGE_NAMES[language]}
                  <ChevronsUpDown className="size-4 opacity-60" />
                </Button>
              }
            />
            <DropdownMenuContent className="w-44">
              <DropdownMenuRadioGroup
                value={language}
                onValueChange={(value) =>
                  setLanguage.mutate({ language: value as UiLanguage })
                }
              >
                {UI_LANGUAGES.map((code) => (
                  <DropdownMenuRadioItem key={code} value={code}>
                    {LANGUAGE_NAMES[code]}
                    {code === language ? (
                      <Check className="ml-auto size-4" />
                    ) : null}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </CardContent>
      </Card>

      {user ? (
        <>
          <Separator className="my-6" />
          <Card>
            <CardHeader>
              <CardTitle>{t("settings:account")}</CardTitle>
            </CardHeader>
            <CardContent className="grid grid-cols-1 gap-x-8 gap-y-1 text-sm sm:grid-cols-2">
              <div className="flex justify-between gap-4 py-1">
                <span className="text-muted-foreground">
                  {t("settings:displayName")}
                </span>
                <span className="font-medium">{user.displayName}</span>
              </div>
              <div className="flex justify-between gap-4 py-1">
                <span className="text-muted-foreground">
                  {t("settings:email")}
                </span>
                <span className="font-medium">{user.email}</span>
              </div>
              <div className="flex justify-between gap-4 py-1">
                <span className="text-muted-foreground">
                  {t("settings:joined")}
                </span>
                <span className="font-medium">
                  {formatDateTime(user.createdAt, { dateStyle: "medium" })}
                </span>
              </div>
              <div className="flex justify-between gap-4 py-1">
                <span className="text-muted-foreground">
                  {t("settings:unitPref")}
                </span>
                <span className="font-medium">
                  {t(`settings:units.${user.unitPref}`)}
                </span>
              </div>
            </CardContent>
          </Card>
        </>
      ) : null}
    </div>
  );
}
