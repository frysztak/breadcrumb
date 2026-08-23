import { useTranslation } from "react-i18next";
import { Inbox, Loader2Icon, TriangleAlert } from "lucide-react";

import { Button } from "@/shared/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/shared/components/ui/card";
import { LogoMark } from "@/shared/components/logo";

/**
 * Share acknowledgement screen (breadcrumb-2dn.15 #3): the landing page for
 * the OS share target. The server 303s here after creating the import job —
 * or the service worker redirects here after forwarding the payload. Lives
 * OUTSIDE the authenticated shell (a cold share launch must render without
 * the auth-guarded layout, and offline error shares must render from
 * precache).
 *
 * The ack error codes are a closed set mirrored from api/src/http/share.ts
 * (plus "network", which only the service worker produces).
 */
export type ShareAckError =
  | "no-input"
  | "unsupported"
  | "heic"
  | "too-many"
  | "too-large"
  | "network"
  | "server";

export function ShareAckPage({
  error,
}: {
  /** The ack error code (?error=) — absence means "saving" (jobId present). */
  error: string | undefined;
}) {
  const { t } = useTranslation();

  const errorCode: ShareAckError | null =
    error === "no-input" ||
    error === "unsupported" ||
    error === "heic" ||
    error === "too-many" ||
    error === "too-large" ||
    error === "network" ||
    error === "server"
      ? error
      : null;

  // Any error param means failure (the server never sends both); an unknown
  // code still renders the error state, with the server message as fallback.
  const isError = error !== undefined;

  return (
    <div className="flex min-h-dvh items-center justify-center bg-background p-6">
      <title>{isError ? t("share:errorTitle") : t("share:ackTitle")}</title>
      <Card className="w-full max-w-sm">
        <CardHeader className="items-center text-center">
          <LogoMark className="size-12" />
          <CardTitle>
            {isError ? t("share:errorTitle") : t("share:ackTitle")}
          </CardTitle>
          <CardDescription>
            {isError
              ? t(`share:errors.${errorCode ?? "server"}`)
              : t("share:ackDescription")}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          <div className="flex items-center justify-center gap-2 pb-1 text-sm text-muted-foreground">
            {isError ? (
              <TriangleAlert
                aria-hidden="true"
                className="size-4 text-(--crumb-300)"
              />
            ) : (
              <Loader2Icon
                aria-hidden="true"
                className="size-4 animate-spin text-(--crumb-300)"
              />
            )}
          </div>
          {/* Plain anchors, not router Links: this entry page is reached via
              a server/service-worker redirect and must render standalone —
              a full load to the shell is correct here (and works offline). */}
          <Button render={<a href="/inbox" />} className="w-full">
            <Inbox data-icon="inline-start" />
            {t("share:openInbox")}
          </Button>
          <Button variant="outline" render={<a href="/" />} className="w-full">
            {t("share:backHome")}
          </Button>
          <p className="pt-1 text-center text-xs text-muted-foreground">
            {t("share:installNote")}
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
