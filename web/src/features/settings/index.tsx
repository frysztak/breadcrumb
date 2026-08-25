import { useTranslation } from "react-i18next";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronsUpDown } from "lucide-react";
import type { UiLanguage } from "@breadcrumb/api";

import { api } from "@/trpc/client";
import { useAuth } from "@/features/auth/use-auth";
import { applyUiLanguage, normalizeLanguage, UI_LANGUAGES } from "@/i18n";
import { formatDateTime } from "@/i18n/format";
import { Button } from "@/shared/components/ui/button";
import { QueryErrorState } from "@/shared/components/query-error-state";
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
import { useInstallPromptStore } from "@/features/pwa/install-prompt";
import { toast } from "@/shared/components/ui/toast";
import { Download } from "lucide-react";

import { ApiTokenSettings } from "./api-token-settings";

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

  // Instance mode (breadcrumb-2dn.10, TECH_DESIGN T7.2): what this
  // deployment is configured to do. Shared with the capture screen — a
  // silently degraded instance reads as "the app is bad", so the state is
  // stated, not hidden.
  const capabilitiesQuery = useQuery(api.settings.capabilities.queryOptions());
  const capabilities = capabilitiesQuery.data;
  const primaryLanguageName =
    capabilities === undefined
      ? null
      : t(`settings:languageNames.${capabilities.primaryLanguage}`, {
          defaultValue: capabilities.primaryLanguage,
        });

  return (
    <div className="mx-auto max-w-(--content-max) px-6 pt-8">
      <title>{t("settings:title")}</title>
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
          <Separator className="my-6" />
          <ApiTokenSettings />
        </>
      ) : null}

      <Separator className="my-6" />
      <Card>
        <CardHeader>
          <CardTitle>{t("settings:instance")}</CardTitle>
          <CardDescription>{t("settings:instanceHint")}</CardDescription>
        </CardHeader>
        <CardContent className="grid grid-cols-1 gap-x-8 gap-y-1 text-sm sm:grid-cols-2">
          {capabilitiesQuery.isError ? (
            <QueryErrorState
              className="sm:col-span-2"
              onRetry={() => capabilitiesQuery.refetch()}
            />
          ) : (
            <>
              <div className="flex flex-col gap-0.5 py-1">
                <div className="flex items-center justify-between gap-4">
                  <span className="text-muted-foreground">
                    {t("settings:vision")}
                  </span>
                  <span
                    className={
                      capabilities?.hasVision
                        ? "font-medium text-emerald-500"
                        : "font-medium text-muted-foreground"
                    }
                  >
                    {capabilities === undefined
                      ? "…"
                      : capabilities.hasVision
                        ? t("settings:enabled")
                        : t("settings:disabled")}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground">
                  {t(
                    capabilities?.hasVision
                      ? "settings:visionEnabledHint"
                      : "settings:visionDisabledHint",
                  )}
                </p>
              </div>
              <div className="flex flex-col gap-0.5 py-1">
                <div className="flex items-center justify-between gap-4">
                  <span className="text-muted-foreground">
                    {t("settings:transcription")}
                  </span>
                  <span
                    className={
                      capabilities?.hasTranscription
                        ? "font-medium text-emerald-500"
                        : "font-medium text-muted-foreground"
                    }
                  >
                    {capabilities === undefined
                      ? "…"
                      : capabilities.hasTranscription
                        ? t("settings:enabled")
                        : t("settings:disabled")}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground">
                  {t(
                    capabilities?.hasTranscription
                      ? "settings:transcriptionEnabledHint"
                      : "settings:transcriptionDisabledHint",
                  )}
                </p>
              </div>
              <div className="flex flex-col gap-0.5 py-1">
                <div className="flex items-center justify-between gap-4">
                  <span className="text-muted-foreground">
                    {t("settings:embeddings")}
                  </span>
                  <span
                    className={
                      capabilities?.hasEmbeddings
                        ? "font-medium text-emerald-500"
                        : "font-medium text-muted-foreground"
                    }
                  >
                    {capabilities === undefined
                      ? "…"
                      : capabilities.hasEmbeddings
                        ? t("settings:enabled")
                        : t("settings:disabled")}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground">
                  {t(
                    capabilities?.hasEmbeddings
                      ? "settings:embeddingsEnabledHint"
                      : "settings:embeddingsDisabledHint",
                  )}
                </p>
              </div>
              <div className="flex justify-between gap-4 py-1">
                <span className="text-muted-foreground">
                  {t("settings:primaryLanguage")}
                </span>
                <span className="font-medium">
                  {primaryLanguageName ?? "…"}
                </span>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      <Separator className="my-6" />
      {/* Install & share (breadcrumb-2dn.15): the OS share target only
          exists once INSTALLED, so installation is functional, not cosmetic
          (UI_DESIGN §8.3) — and iOS Safari does not implement Web Share
          Target at all, which is a platform hole the design does NOT route
          around; it is stated here so nobody re-discovers it in testing. */}
      <InstallShareCard />
    </div>
  );
}

function InstallShareCard() {
  const { t } = useTranslation();
  const { canInstall, installed, promptInstall } = useInstallPromptStore();

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("settings:install")}</CardTitle>
        <CardDescription>{t("settings:installHint")}</CardDescription>
      </CardHeader>
      <CardContent className="grid grid-cols-1 gap-x-8 gap-y-3 text-sm">
        {canInstall ? (
          <Button
            className="w-full sm:w-fit"
            onClick={() => {
              void promptInstall().then((accepted) => {
                if (accepted) {
                  toast.add({
                    type: "success",
                    title: t("settings:installed"),
                  });
                }
              });
            }}
          >
            <Download data-icon="inline-start" />
            {t("settings:installButton")}
          </Button>
        ) : installed ? (
          <p className="text-xs text-muted-foreground">
            {t("settings:installedHint")}
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">
            {t("settings:installChromiumHint")}
          </p>
        )}
        <div className="flex flex-col gap-0.5 py-1">
          <div className="flex items-center justify-between gap-4">
            <span className="text-muted-foreground">
              {t("settings:shareTarget")}
            </span>
          </div>
          <p className="text-xs text-muted-foreground">
            {t("settings:shareTargetHint")}
          </p>
          <p className="text-xs text-(--crumb-300)">
            {t("settings:shareTargetIos")}
          </p>
        </div>
        <div className="flex flex-col gap-0.5 py-1">
          <div className="flex items-center justify-between gap-4">
            <span className="text-muted-foreground">
              {t("settings:offlineShell")}
            </span>
          </div>
          <p className="text-xs text-muted-foreground">
            {t("settings:offlineShellHint")}
          </p>
        </div>
      </CardContent>
    </Card>
  );
}
