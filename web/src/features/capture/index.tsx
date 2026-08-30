import * as React from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { api } from "@/trpc/client";
import { queryClient } from "@/shared/lib/query-client";
import { toast } from "@/shared/components/ui/toast";
import { QueryErrorState } from "@/shared/components/query-error-state";
import { CaptureScreen, type CaptureCapabilities } from "./capture-screen";
import { uploadPhotos } from "./upload";

/** localStorage key for the translate toggle (DESIGN §3: sticky per user). */
const TRANSLATE_STORAGE_KEY = "breadcrumb.captureTranslate";

function loadTranslate(): boolean {
  try {
    const stored = localStorage.getItem(TRANSLATE_STORAGE_KEY);
    if (stored !== null) return stored === "1";
  } catch {
    // localStorage unavailable (private mode) — fall back to the default.
  }
  return true; // DEFAULT ON (DESIGN §3, breadcrumb-ecf)
}

/**
 * The Add recipe page (breadcrumb-2dn.10) — the wiring half of the capture
 * screen: capabilities from settings.capabilities (disables the photo lane
 * without a vision model), the two queued mutations (capture.fromUrl, the
 * /api/upload multipart route), the translate toggle persisted locally, and
 * the optimistic inbox entry (invalidate jobs queries — the SSE stream in
 * the shell takes over from there, use-event-stream.ts).
 *
 * Queued paths acknowledge immediately with a toast linking to the inbox —
 * never a blocking spinner (mockup §1.3). The form resets so the user can
 * capture again; they dismiss themselves.
 */
export function CapturePage() {
  const { t } = useTranslation();
  const router = useRouter();
  const [translate, setTranslate] = useStatePersisted();

  const capabilitiesQuery = useQuery(api.settings.capabilities.queryOptions());
  const capabilities = capabilitiesQuery.data;

  // Mirror the sticky toggle to the user row (auth.setDefaultTranslate) so
  // the OS share target — no toggle of its own — applies the same default
  // server-side (2dn.15, UI_DESIGN §8.2). Fire-and-forget: localStorage is
  // the instant local state, the row is the cross-device source of truth.
  const setDefaultTranslate = useMutation(
    api.auth.setDefaultTranslate.mutationOptions(),
  );
  const onTranslateChange = (next: boolean) => {
    setTranslate(next);
    setDefaultTranslate.mutate({ translate: next });
  };

  const queuedToast = (title: string) => {
    toast.add({
      type: "success",
      title,
      description: t("capture:queued.description"),
      timeout: 6000,
      actionProps: {
        children: t("capture:queued.viewInbox"),
        onClick: () => void router.navigate({ to: "/inbox" }),
      },
    });
  };

  // The server already has this URL (2dn.18): the pipeline was skipped, so
  // the toast links straight to the existing library copy instead of the
  // "queued" copy.
  const duplicateToast = (recipeId: string) => {
    toast.add({
      type: "success",
      title: t("capture:duplicate.title"),
      description: t("capture:duplicate.description"),
      timeout: 6000,
      actionProps: {
        children: t("capture:duplicate.viewRecipe"),
        onClick: () =>
          void router.navigate({
            to: "/recipes/$recipeId",
            params: { recipeId },
          }),
      },
    });
  };

  // Server-side rejections (validation, rate limits, outages) are rare after
  // the client-side checks — surface them inline with a translated message.
  const inlineSubmitError = (err: unknown) => {
    const data = (err as { data?: { code?: string; appCode?: string } })?.data;
    if (
      data?.appCode === "VALIDATION" ||
      data?.code === "BAD_REQUEST" ||
      data?.code === "CONFLICT"
    ) {
      return t("capture:submitError.validation");
    }
    return t("capture:submitError.generic");
  };

  const queueUrl = useMutation(
    api.capture.fromUrl.mutationOptions({
      onSuccess: (data) => {
        queryClient.invalidateQueries(api.jobs.pathFilter());
        if (data.duplicateRecipeId !== null) {
          duplicateToast(data.duplicateRecipeId);
        } else {
          queuedToast(t("capture:queued.title"));
        }
      },
    }),
  );
  const queueText = useMutation(
    api.capture.fromText.mutationOptions({
      onSuccess: () => {
        queryClient.invalidateQueries(api.jobs.pathFilter());
        queuedToast(t("capture:queued.title"));
      },
    }),
  );

  if (capabilitiesQuery.isError) {
    return (
      <div className="mx-auto max-w-(--content-max) px-6 pt-8">
        <QueryErrorState onRetry={() => capabilitiesQuery.refetch()} />
      </div>
    );
  }

  return (
    <>
      <title>{t("capture:title")}</title>
      <CaptureScreen
        capabilities={capabilities as CaptureCapabilities | undefined}
        translate={translate}
        onTranslateChange={onTranslateChange}
        onQueueUrl={async (url) => {
          try {
            await queueUrl.mutateAsync({ url, translate });
          } catch (err) {
            console.warn("capture.fromUrl failed", err);
            throw new Error(inlineSubmitError(err));
          }
        }}
        onQueuePhotos={async (files) => {
          try {
            await uploadPhotos(files, translate);
            queryClient.invalidateQueries(api.jobs.pathFilter());
            queuedToast(
              t("capture:queued.photoTitle", { count: files.length }),
            );
          } catch (err) {
            console.warn("photo upload failed", err);
            throw new Error(t("capture:lanes.photo.errors.uploadFailed"));
          }
        }}
        onQueueText={async (text) => {
          try {
            await queueText.mutateAsync({ text, translate });
          } catch (err) {
            console.warn("capture.fromText failed", err);
            throw new Error(inlineSubmitError(err));
          }
        }}
        onOpenEditor={(title) =>
          void router.navigate({
            to: "/recipes/new",
            search: title === "" ? {} : { title },
          })
        }
      />
    </>
  );
}

/** useState backed by localStorage (default ON). Writes are fire-and-forget. */
function useStatePersisted(): [boolean, (value: boolean) => void] {
  const [value, setValue] = React.useState(loadTranslate);
  const set = (next: boolean) => {
    setValue(next);
    try {
      localStorage.setItem(TRANSLATE_STORAGE_KEY, next ? "1" : "0");
    } catch {
      // private mode — the choice just doesn't stick
    }
  };
  return [value, set];
}
