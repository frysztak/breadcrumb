import * as React from "react";
import { useFormStatus } from "react-dom";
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
import { Textarea } from "@/shared/components/ui/textarea";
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
  /** Queue a pasted-text capture. Rejects with an already-translated message. */
  onQueueText: (text: string) => Promise<void>;
  /** Start a manually authored recipe in the full editor. */
  onOpenEditor: () => void;
  /** Story/test seam: seed the photo previews (object URLs created here). */
  initialPhotos?: File[];
}

interface PhotoItem {
  id: string;
  file: File;
}

/** Mirrors capture.fromText's zod perimeter. */
export const MAX_TEXT_CHARS = 200_000;

interface CaptureActionState {
  error: string | null;
}

/**
 * The Add recipe screen (breadcrumb-2dn.10, mockup §1.3 screens 1b/1c):
 * four lanes — paste a URL (primary), photo(s), unstructured text, start
 * blank — and ONE translate toggle beneath them applying to the three queued
 * lanes.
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
  onQueueText,
  onOpenEditor,
  initialPhotos = [],
}: CaptureScreenProps) {
  const { t } = useTranslation();
  // Mockup §1.3 decision: dedicated screen on desktop, sheet on mobile.
  // The phone shell itself (share target, mobile nav) lands with 2dn.15;
  // here the page bottom-anchors with sheet chrome on small screens.
  const isMobile = useIsMobile();
  const urlFormRef = React.useRef<HTMLFormElement>(null);
  const [urlState, urlAction] = React.useActionState(
    async (
      _previous: CaptureActionState,
      formData: FormData,
    ): Promise<CaptureActionState> => {
      const rawUrl = formData.get("url");
      const url = typeof rawUrl === "string" ? rawUrl : "";
      const errorKey = checkCaptureUrl(url);
      if (errorKey !== null) {
        return {
          error: t(`capture:lanes.url.errors.${errorKey}`),
        };
      }

      try {
        await onQueueUrl(url.trim());
        urlFormRef.current?.reset();
        return { error: null };
      } catch (err) {
        return {
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
    { error: null },
  );
  const textFormRef = React.useRef<HTMLFormElement>(null);
  const textAreaRef = React.useRef<HTMLTextAreaElement>(null);
  const [textValue, setTextValue] = React.useState("");
  const [textState, textAction, textPending] = React.useActionState(
    async (
      _previous: CaptureActionState,
      formData: FormData,
    ): Promise<CaptureActionState> => {
      const rawText = formData.get("text");
      const text = typeof rawText === "string" ? rawText : "";
      if (text.trim() === "") {
        return { error: t("capture:lanes.text.errors.empty") };
      }
      if (text.length > MAX_TEXT_CHARS) {
        return {
          error: t("capture:lanes.text.errors.tooLong", {
            max: MAX_TEXT_CHARS,
          }),
        };
      }

      try {
        await onQueueText(text.trim());
        setTextValue("");
        textFormRef.current?.reset();
        return { error: null };
      } catch (err) {
        return {
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
    { error: null },
  );
  React.useLayoutEffect(() => {
    const textarea = textAreaRef.current;
    if (textarea === null) return;
    textarea.style.height = "auto";
    textarea.style.height = `${Math.max(textarea.scrollHeight, 128)}px`;
  }, [textValue]);
  const textLengthError =
    textValue.length > MAX_TEXT_CHARS
      ? t("capture:lanes.text.errors.tooLong", { max: MAX_TEXT_CHARS })
      : null;
  const visibleTextError = textState.error ?? textLengthError;
  const [photos, setPhotos] = React.useState<PhotoItem[]>(() =>
    initialPhotos.map((file, index) => ({
      id: `initial-${index}-${file.name}`,
      file,
    })),
  );
  const [photoErrors, setPhotoErrors] = React.useState<string[]>([]);
  const [dragActive, setDragActive] = React.useState(false);
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const [photoState, photoAction, photoPending] = React.useActionState(
    async (
      _previous: CaptureActionState,
      _formData: FormData,
    ): Promise<CaptureActionState> => {
      void _previous;
      void _formData;
      if (photos.length === 0) return { error: null };
      setPhotoErrors([]);
      try {
        await onQueuePhotos(photos.map((photo) => photo.file));
        setPhotos([]);
        return { error: null };
      } catch (err) {
        return {
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
    { error: null },
  );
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

  const addFiles = (incoming: FileList | File[]) => {
    if (photoPending) return;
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
          id: crypto.randomUUID(),
          file,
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
    if (photoPending) return;
    setPhotos((prev) => prev.filter((_, i) => i !== index));
  };

  const visiblePhotoErrors = [
    ...photoErrors,
    ...(photoState.error === null ? [] : [photoState.error]),
  ];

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
                ref={urlFormRef}
                action={urlAction}
                noValidate
                className="flex flex-col gap-3"
              >
                <div className="relative">
                  <Link2
                    aria-hidden
                    className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
                  />
                  <input
                    name="url"
                    type="url"
                    placeholder={t("capture:lanes.url.placeholder")}
                    aria-label={t("capture:lanes.url.title")}
                    aria-invalid={urlState.error !== null}
                    className={cn(
                      "h-8 w-full min-w-0 rounded-lg border border-input bg-transparent py-1 pr-2.5 pl-8 text-base transition-colors outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 md:text-sm dark:bg-input/30",
                      urlState.error !== null &&
                        "border-destructive ring-3 ring-destructive/20",
                    )}
                  />
                </div>
                {urlState.error !== null ? (
                  <p
                    role="alert"
                    className="text-xs font-medium text-destructive"
                  >
                    {urlState.error}
                  </p>
                ) : null}
                <CaptureSubmitButton
                  pendingLabel={t("capture:lanes.url.queueing")}
                >
                  {t("capture:lanes.url.queue")}
                </CaptureSubmitButton>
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
              <form action={photoAction} className="flex flex-col gap-3">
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
                  name="files"
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  multiple
                  className="sr-only"
                  disabled={!visionAvailable || photoPending}
                  onChange={(e) => {
                    if (e.target.files) addFiles(e.target.files);
                    e.target.value = ""; // allow re-selecting the same file
                  }}
                />
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={!visionAvailable || photoPending}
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
                        key={photo.id}
                        className="group relative aspect-square"
                      >
                        <PhotoPreview file={photo.file} />
                        <button
                          type="button"
                          onClick={() => removePhoto(i)}
                          disabled={photoPending}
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

                {visiblePhotoErrors.length > 0 ? (
                  <Alert variant="destructive">
                    <AlertDescription className="flex flex-col gap-1">
                      {visiblePhotoErrors.map((err, i) => (
                        <span key={i}>{err}</span>
                      ))}
                    </AlertDescription>
                  </Alert>
                ) : null}

                <CaptureSubmitButton
                  disabled={photos.length === 0 || !visionAvailable}
                  pendingLabel={t("capture:lanes.photo.queueing")}
                >
                  {t("capture:lanes.photo.queue", { count: photos.length })}
                </CaptureSubmitButton>
              </form>
            </CardContent>
          </Card>

          {/* ---- Lane 3: paste unstructured text ---- */}
          <Card>
            <CardHeader>
              <CardTitle>{t("capture:lanes.text.title")}</CardTitle>
              <CardDescription>{t("capture:lanes.text.hint")}</CardDescription>
            </CardHeader>
            <CardContent>
              <form
                ref={textFormRef}
                action={textAction}
                noValidate
                className="flex flex-col gap-3"
              >
                <Textarea
                  ref={textAreaRef}
                  name="text"
                  rows={4}
                  value={textValue}
                  placeholder={t("capture:lanes.text.placeholder")}
                  aria-label={t("capture:lanes.text.title")}
                  aria-invalid={visibleTextError !== null}
                  onChange={(event) => setTextValue(event.target.value)}
                  onKeyDown={(event) => {
                    if (
                      (event.ctrlKey || event.metaKey) &&
                      event.key === "Enter"
                    ) {
                      event.preventDefault();
                      if (!textPending) textFormRef.current?.requestSubmit();
                    }
                  }}
                  className="min-h-32 resize-none overflow-hidden"
                />
                <div className="flex flex-wrap justify-between gap-x-3 gap-y-1 text-xs text-muted-foreground">
                  <span>
                    {t("capture:lanes.text.characters", {
                      count: textValue.length,
                      max: MAX_TEXT_CHARS,
                    })}
                  </span>
                  <span>{t("capture:lanes.text.shortcut")}</span>
                </div>
                {visibleTextError !== null ? (
                  <p
                    role="alert"
                    className="text-xs font-medium text-destructive"
                  >
                    {visibleTextError}
                  </p>
                ) : null}
                <CaptureSubmitButton
                  pendingLabel={t("capture:lanes.text.queueing")}
                >
                  {t("capture:lanes.text.queue")}
                </CaptureSubmitButton>
              </form>
            </CardContent>
          </Card>

          {/* ---- Lane 4: start blank ---- */}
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

        {/* ---- Translate toggle: ONE for the screen, applies to the three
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

function CaptureSubmitButton({
  children,
  disabled = false,
  pendingLabel,
}: {
  children: React.ReactNode;
  disabled?: boolean;
  pendingLabel: string;
}) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" disabled={disabled || pending}>
      <Upload data-icon="inline-start" />
      {pending ? pendingLabel : children}
    </Button>
  );
}

class PhotoPreviewStore {
  private readonly listeners = new Set<() => void>();
  private preview: string | null = null;

  constructor(private readonly file: File) {}

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    if (this.listeners.size === 1) {
      this.preview = URL.createObjectURL(this.file);
      listener();
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0 && this.preview !== null) {
        URL.revokeObjectURL(this.preview);
        this.preview = null;
      }
    };
  };

  readonly getSnapshot = (): string | null => this.preview;
}

function PhotoPreview({ file }: { file: File }) {
  const [store] = React.useState(() => new PhotoPreviewStore(file));
  const preview = React.useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    () => null,
  );

  return preview === null ? (
    <div className="size-full rounded-md bg-muted" aria-hidden="true" />
  ) : (
    <img src={preview} alt="" className="size-full rounded-md object-cover" />
  );
}
