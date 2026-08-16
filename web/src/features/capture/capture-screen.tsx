import * as React from "react";
import { useTranslation } from "react-i18next";
import { Camera, ImagePlus, Link2, PencilLine, Upload, X } from "lucide-react";

import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/shared/components/ui/card";
import { Alert, AlertDescription } from "@/shared/components/ui/alert";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/shared/components/ui/tooltip";
import { checkCaptureUrl } from "./url-check";
import { MAX_PHOTOS, photoError } from "./upload";
import { useIsMobile } from "@/shared/hooks/use-mobile";

/** The instance-mode surface settings.capabilities returns (2dn.10). */
export interface CaptureCapabilities {
  hasVision: boolean;
  hasEmbeddings: boolean;
  primaryLanguage: string;
}

interface CaptureScreenProps {
  /** undefined while the capabilities query is still loading. */
  capabilities: CaptureCapabilities | undefined;
  translate: boolean;
  onTranslateChange: (value: boolean) => void;
  /** Queue a URL capture. Rejects with an already-translated message. */
  onQueueUrl: (url: string) => Promise<void>;
  /** Queue a photo capture. Rejects with an already-translated message. */
  onQueuePhotos: (files: File[]) => Promise<void>;
  /** Start a manually authored recipe in the full editor. */
  onOpenEditor: () => void;
  /** Story/test seam: seed the photo previews (object URLs created here). */
  initialPhotos?: File[];
  /** Story/test seam: render a lane mid-queue (button pending state). */
  initialSubmitting?: boolean;
}

interface PhotoItem {
  file: File;
  /** object URL for the preview thumbnail — revoked on remove. */
  preview: string;
}

/**
 * The Add recipe screen (breadcrumb-2dn.10, mockup §1.3 screens 1b/1c):
 * three lanes — paste a URL (primary), photo(s)
 * (drop zone + picker + previews), start blank — and ONE translate toggle
 * beneath them applying to the two queued lanes.
 *
 * Presentational: the page (index.tsx) wires tRPC/query state in; stories
 * render this component with props.
 */
export function CaptureScreen({
  capabilities,
  translate,
  onTranslateChange,
  onQueueUrl,
  onQueuePhotos,
  onOpenEditor,
  initialPhotos = [],
  initialSubmitting = false,
}: CaptureScreenProps) {
  const { t } = useTranslation();
  // Mockup §1.3 decision: dedicated screen on desktop, sheet on mobile.
  // The phone shell itself (share target, mobile nav) lands with 2dn.15;
  // here the page bottom-anchors with sheet chrome on small screens.
  const isMobile = useIsMobile();
  const [url, setUrl] = React.useState("");
  const [urlError, setUrlError] = React.useState<string | null>(null);
  const [submittingUrl, setSubmittingUrl] = React.useState(initialSubmitting);

  const [photos, setPhotos] = React.useState<PhotoItem[]>(() =>
    initialPhotos.map((file) => ({ file, preview: URL.createObjectURL(file) })),
  );
  const [photoErrors, setPhotoErrors] = React.useState<string[]>([]);
  const [dragActive, setDragActive] = React.useState(false);
  const [submittingPhotos, setSubmittingPhotos] =
    React.useState(initialSubmitting);
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  // Always-current photos for the unmount cleanup (the effect must not
  // close over a stale render's list).
  const photosRef = React.useRef<PhotoItem[]>([]);
  photosRef.current = photos;

  const visionAvailable = capabilities?.hasVision ?? false;
  const language = capabilities?.primaryLanguage ?? "en";
  // The toggle explanation needs the language name in the right grammatical
  // case for the hint sentence ("Zapisz ten przepis po polsku") — separate
  // locative map per locale, fallback to the code itself.
  const languageLabel = t(`capture:languages.${language}`, {
    defaultValue: language,
  });
  const languageLocative = t(`capture:languages.locative.${language}`, {
    defaultValue: language,
  });

  const submitUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    const errorKey = checkCaptureUrl(url);
    if (errorKey !== null) {
      setUrlError(t(`capture:lanes.url.errors.${errorKey}`));
      return;
    }
    setUrlError(null);
    setSubmittingUrl(true);
    try {
      await onQueueUrl(url.trim());
      setUrl("");
    } catch (err) {
      setUrlError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmittingUrl(false);
    }
  };

  const addFiles = (incoming: FileList | File[]) => {
    const files = Array.from(incoming);
    const errors: string[] = [];
    const accepted: File[] = [];
    for (const file of files) {
      if (photos.length + accepted.length >= MAX_PHOTOS) {
        errors.push(
          t("capture:lanes.photo.errors.tooMany", { max: MAX_PHOTOS }),
        );
        break;
      }
      const err = photoError(file, t);
      if (err !== null) errors.push(err);
      else accepted.push(file);
    }
    if (errors.length > 0) setPhotoErrors(errors);
    if (accepted.length > 0) {
      setPhotos((prev) => [
        ...prev,
        ...accepted.map((file) => ({
          file,
          preview: URL.createObjectURL(file),
        })),
      ]);
      // Only a fully clean selection clears previous errors — otherwise the
      // accepted subset would wipe the "too many photos" message and the
      // rejected page would disappear silently, the exact failure the
      // server-side cap exists to prevent.
      if (errors.length === 0) setPhotoErrors([]);
    }
  };

  const removePhoto = (index: number) => {
    setPhotos((prev) => {
      const target = prev[index];
      if (target) URL.revokeObjectURL(target.preview);
      return prev.filter((_, i) => i !== index);
    });
  };

  // Revoke preview URLs on unmount so object URLs never leak.
  React.useEffect(
    () => () =>
      photosRef.current.forEach((p) => URL.revokeObjectURL(p.preview)),
    [],
  );

  const submitPhotos = async () => {
    if (photos.length === 0 || submittingPhotos) return;
    setPhotoErrors([]);
    setSubmittingPhotos(true);
    try {
      await onQueuePhotos(photos.map((p) => p.file));
      photos.forEach((p) => URL.revokeObjectURL(p.preview));
      setPhotos([]);
    } catch (err) {
      setPhotoErrors([err instanceof Error ? err.message : String(err)]);
    } finally {
      setSubmittingPhotos(false);
    }
  };

  const dropzoneProps = {
    onDragOver: (e: React.DragEvent) => {
      e.preventDefault();
      setDragActive(true);
    },
    onDragLeave: () => setDragActive(false),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      setDragActive(false);
      if (visionAvailable) addFiles(e.dataTransfer.files);
    },
  };

  return (
    <div
      className={cn(
        "mx-auto max-w-(--content-max)",
        isMobile
          ? "flex min-h-full flex-col justify-end px-3 pt-3 pb-4"
          : "px-6 pt-8",
      )}
    >
      <div
        className={cn(
          isMobile &&
            "flex flex-col gap-4 rounded-t-2xl border border-b-0 border-border bg-card px-4 pt-2 pb-5 shadow-lg",
        )}
      >
        {isMobile ? (
          <div className="mx-auto h-1 w-9 flex-none rounded-full bg-border" />
        ) : null}
        <h1 className="font-display text-3xl font-medium tracking-tight text-foreground">
          {t("capture:title")}
        </h1>
        <p className="mt-2 max-w-160 text-sm text-muted-foreground">
          {t("capture:intro")}
        </p>

        <div className="mt-6 grid grid-cols-1 items-start gap-5 sm:grid-cols-3">
          {/* ---- Lane 1: paste a URL (primary) ---- */}
          <Card>
            <CardHeader>
              <CardTitle>{t("capture:lanes.url.title")}</CardTitle>
              <CardDescription>{t("capture:lanes.url.hint")}</CardDescription>
            </CardHeader>
            <CardContent>
              <form
                onSubmit={submitUrl}
                noValidate
                className="flex flex-col gap-3"
              >
                <div className="relative">
                  <Link2
                    aria-hidden
                    className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
                  />
                  <input
                    type="url"
                    value={url}
                    onChange={(e) => {
                      setUrl(e.target.value);
                      if (urlError !== null) setUrlError(null);
                    }}
                    placeholder={t("capture:lanes.url.placeholder")}
                    aria-label={t("capture:lanes.url.title")}
                    aria-invalid={urlError !== null}
                    className={cn(
                      "h-8 w-full min-w-0 rounded-lg border border-input bg-transparent py-1 pr-2.5 pl-8 text-base transition-colors outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 md:text-sm dark:bg-input/30",
                      urlError !== null &&
                        "border-destructive ring-3 ring-destructive/20",
                    )}
                  />
                </div>
                {urlError !== null ? (
                  <p
                    role="alert"
                    className="text-xs font-medium text-destructive"
                  >
                    {urlError}
                  </p>
                ) : null}
                <Button type="submit" disabled={submittingUrl}>
                  <Upload data-icon="inline-start" />
                  {submittingUrl
                    ? t("capture:lanes.url.queueing")
                    : t("capture:lanes.url.queue")}
                </Button>
              </form>
            </CardContent>
          </Card>

          {/* ---- Lane 2: photo(s) — disabled without a vision model ---- */}
          <Card
            className={cn(
              "relative",
              !visionAvailable && "opacity-60 [&_*]:pointer-events-none",
            )}
          >
            <CardHeader>
              <CardTitle>{t("capture:lanes.photo.title")}</CardTitle>
              <CardDescription>{t("capture:lanes.photo.hint")}</CardDescription>
            </CardHeader>
            <CardContent>
              <div className="flex flex-col gap-3">
                <Tooltip open={!visionAvailable}>
                  <TooltipTrigger
                    render={
                      <div
                        {...dropzoneProps}
                        onClick={() => fileInputRef.current?.click()}
                        role="button"
                        tabIndex={visionAvailable ? 0 : -1}
                        onKeyDown={(e) => {
                          if (
                            visionAvailable &&
                            (e.key === "Enter" || e.key === " ")
                          ) {
                            fileInputRef.current?.click();
                          }
                        }}
                        aria-disabled={!visionAvailable}
                        aria-label={t("capture:lanes.photo.title")}
                        className={cn(
                          "flex cursor-pointer flex-col items-center gap-2 rounded-lg border border-dashed border-border bg-muted px-6 py-6 text-center transition-colors",
                          dragActive && "border-primary bg-primary/5",
                        )}
                      >
                        <Camera
                          aria-hidden
                          className="size-5 text-muted-foreground"
                        />
                        <span className="text-sm font-medium text-foreground">
                          {dragActive
                            ? t("capture:lanes.photo.dropActive")
                            : t("capture:lanes.photo.drop")}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {t("capture:lanes.photo.subtitle")}
                        </span>
                      </div>
                    }
                  />
                  <TooltipContent className="max-w-64 text-center">
                    {t("capture:lanes.photo.errors.visionUnavailable")}
                  </TooltipContent>
                </Tooltip>

                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/heic"
                  multiple
                  className="sr-only"
                  disabled={!visionAvailable}
                  onChange={(e) => {
                    if (e.target.files) addFiles(e.target.files);
                    e.target.value = ""; // allow re-selecting the same file
                  }}
                />
                <Button
                  variant="outline"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={!visionAvailable}
                >
                  <ImagePlus data-icon="inline-start" />
                  {photos.length > 0
                    ? t("capture:lanes.photo.addMore")
                    : t("capture:lanes.photo.browse")}
                </Button>

                {photos.length > 0 ? (
                  <ul className="grid grid-cols-3 gap-2">
                    {photos.map((photo, i) => (
                      <li
                        key={photo.preview}
                        className="group relative aspect-square"
                      >
                        <img
                          src={photo.preview}
                          alt=""
                          className="size-full rounded-md object-cover"
                        />
                        <button
                          type="button"
                          onClick={() => removePhoto(i)}
                          aria-label={t("capture:lanes.photo.remove", {
                            name: photo.file.name,
                          })}
                          className="absolute top-1 right-1 rounded-full bg-black/60 p-1 text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
                        >
                          <X aria-hidden className="size-3" />
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}

                {photoErrors.length > 0 ? (
                  <Alert variant="destructive">
                    <AlertDescription className="flex flex-col gap-1">
                      {photoErrors.map((err, i) => (
                        <span key={i}>{err}</span>
                      ))}
                    </AlertDescription>
                  </Alert>
                ) : null}

                <Button
                  onClick={submitPhotos}
                  disabled={
                    photos.length === 0 || submittingPhotos || !visionAvailable
                  }
                >
                  <Upload data-icon="inline-start" />
                  {submittingPhotos
                    ? t("capture:lanes.photo.queueing")
                    : t("capture:lanes.photo.queue", { count: photos.length })}
                </Button>
              </div>
            </CardContent>
          </Card>

          {/* ---- Lane 3: start blank ---- */}
          <Card>
            <CardHeader>
              <CardTitle>{t("capture:lanes.blank.title")}</CardTitle>
              <CardDescription>{t("capture:lanes.blank.hint")}</CardDescription>
            </CardHeader>
            <CardContent>
              <div className="flex flex-col gap-3">
                <p className="text-sm text-muted-foreground">
                  {t("capture:lanes.blank.text")}
                </p>
                <Button variant="secondary" onClick={onOpenEditor}>
                  <PencilLine data-icon="inline-start" />
                  {t("capture:lanes.blank.open")}
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>

        {/* ---- Translate toggle: ONE for the screen, applies to the two
          queued lanes; start-blank has nothing to translate (breadcrumb-ecf) ---- */}
        <div className="mt-6 flex items-center gap-3 rounded-xl border border-border bg-card px-4 py-3">
          <input
            id="capture-translate"
            type="checkbox"
            checked={translate}
            onChange={(e) => onTranslateChange(e.target.checked)}
            className="size-4 accent-primary"
          />
          <label htmlFor="capture-translate" className="cursor-pointer">
            <span className="block text-sm font-medium text-foreground">
              {t("capture:translate.label", { language: languageLabel })}
            </span>
            <span className="block text-xs text-muted-foreground">
              {t("capture:translate.hint", { language: languageLocative })}
            </span>
          </label>
        </div>
      </div>
    </div>
  );
}
