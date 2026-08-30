import * as React from "react";
import { useFormStatus } from "react-dom";
import { useTranslation } from "react-i18next";
import {
  Camera,
  ClipboardType,
  ImagePlus,
  Link2,
  PencilLine,
  Upload,
  X,
} from "lucide-react";

import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/components/ui/button";
import { Alert, AlertDescription } from "@/shared/components/ui/alert";
import { Input } from "@/shared/components/ui/input";
import { Textarea } from "@/shared/components/ui/textarea";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/shared/components/ui/tabs";
import { checkCaptureUrl } from "./url-check";
import { MAX_PHOTOS, photoError } from "./upload";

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
  /** Start a manually authored recipe in the full editor, optionally titled. */
  onOpenEditor: (title: string) => void;
  /** Story/test seam: seed the photo previews (object URLs created here). */
  initialPhotos?: File[];
  /** Story/test seam: which lane opens first. */
  initialLane?: Lane;
}

interface PhotoItem {
  id: string;
  file: File;
}

/** Mirrors capture.fromText's zod perimeter. */
export const MAX_TEXT_CHARS = 200_000;

type Lane = "url" | "text" | "photo" | "blank";

interface CaptureActionState {
  error: string | null;
}

/**
 * The Add recipe screen ("Add Recipe Redesign.dc.html", variant 1b): the four
 * lanes — a URL, pasted text, photo(s), start blank — collapsed into ONE card
 * with a switcher on top. Exactly one field and one button are visible at a
 * time, and the card's footer carries the translate toggle (the three queued
 * lanes) or the blank lane's note.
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
  initialLane = "url",
}: CaptureScreenProps) {
  const { t } = useTranslation();
  const [lane, setLane] = React.useState<Lane>(initialLane);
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
  const [blankTitle, setBlankTitle] = React.useState("");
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

  const translateToggle = (id: string) => (
    <div className="flex items-start gap-2.5">
      <input
        id={id}
        type="checkbox"
        checked={translate}
        onChange={(e) => onTranslateChange(e.target.checked)}
        className="mt-0.5 size-4 accent-primary"
      />
      <label htmlFor={id} className="cursor-pointer">
        <span className="block text-sm font-medium text-foreground">
          {t("capture:translate.label", { language: languageLabel })}
        </span>
        {/* Desktop keeps the footer to one line; the phone has the room. */}
        <span className="block text-xs text-(--text-muted) sm:hidden">
          {t("capture:translate.hint", { language: languageLocative })}
        </span>
      </label>
    </div>
  );

  return (
    <div className="mx-auto w-full max-w-[680px] px-4 pt-6 pb-10 sm:px-6 sm:pt-8">
      <div className="flex flex-col gap-2">
        <h1 className="type-title tracking-tight text-(--text-strong)">
          {t("capture:title")}
        </h1>
        <p className="type-body text-(--text-muted) text-pretty">
          {t("capture:intro")}
        </p>
      </div>

      <Tabs
        value={lane}
        onValueChange={(value) => setLane(value as Lane)}
        className="mt-6 gap-0 overflow-hidden rounded-xl border border-(--border-subtle) bg-card shadow-[var(--shadow-sm)]"
      >
        {/* The switcher: four lanes, one strip. Active reads as the DS's soft
            amber chip (--primary-soft), not shadcn's raised white pill. */}
        <TabsList
          className="grid h-auto w-full grid-cols-2 gap-0.5 rounded-none border-b border-(--border-subtle) bg-(--surface-inset) p-1.5 group-data-horizontal/tabs:h-auto sm:grid-cols-4"
        >
          <LaneTab value="url" icon={<Link2 />} label={t("capture:tabs.url")} />
          <LaneTab
            value="text"
            icon={<ClipboardType />}
            label={t("capture:tabs.text")}
          />
          <LaneTab
            value="photo"
            icon={<Camera />}
            label={t("capture:tabs.photo")}
          />
          <LaneTab
            value="blank"
            icon={<PencilLine />}
            label={t("capture:tabs.blank")}
          />
        </TabsList>

        {/* ---- Lane 1: paste a URL ---- */}
        <TabsContent value="url">
          <form ref={urlFormRef} action={urlAction} noValidate>
            <LanePanel
              title={t("capture:lanes.url.title")}
              hint={t("capture:lanes.url.hint")}
            >
              <div className="relative">
                <Link2
                  aria-hidden
                  className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-(--text-muted)"
                />
                <Input
                  name="url"
                  type="url"
                  placeholder={t("capture:lanes.url.placeholder")}
                  aria-label={t("capture:lanes.url.title")}
                  aria-invalid={urlState.error !== null}
                  className="h-[42px] pl-8 sm:h-[34px]"
                />
              </div>
              <LaneError message={urlState.error} />
            </LanePanel>
            <LaneFooter left={translateToggle("capture-translate-url")}>
              <LaneSubmit pendingLabel={t("capture:lanes.url.queueing")}>
                {t("capture:lanes.url.queue")}
              </LaneSubmit>
            </LaneFooter>
          </form>
        </TabsContent>

        {/* ---- Lane 2: paste unstructured text ---- */}
        <TabsContent value="text">
          <form ref={textFormRef} action={textAction} noValidate>
            <LanePanel
              title={t("capture:lanes.text.title")}
              hint={t("capture:lanes.text.hint")}
            >
              <Textarea
                name="text"
                rows={8}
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
                // field-sizing-content (the Textarea default) would grow the
                // card as you paste; the lane owns a fixed box instead so the
                // switcher never jumps under the pointer.
                className="min-h-[230px] resize-none [field-sizing:fixed] sm:min-h-[190px]"
              />
              <div className="flex flex-wrap justify-between gap-x-3 gap-y-1 text-[11px] text-(--text-subtle)">
                <span className="font-mono">
                  {t("capture:lanes.text.characters", {
                    count: textValue.length,
                    max: MAX_TEXT_CHARS,
                  })}
                </span>
                <span className="hidden sm:inline">
                  {t("capture:lanes.text.shortcut")}
                </span>
              </div>
              <LaneError message={visibleTextError} />
            </LanePanel>
            <LaneFooter left={translateToggle("capture-translate-text")}>
              <LaneSubmit pendingLabel={t("capture:lanes.text.queueing")}>
                {t("capture:lanes.text.queue")}
              </LaneSubmit>
            </LaneFooter>
          </form>
        </TabsContent>

        {/* ---- Lane 3: photo(s) — inert without a vision model ---- */}
        <TabsContent value="photo">
          <form action={photoAction}>
            <LanePanel
              title={t("capture:lanes.photo.title")}
              hint={t("capture:lanes.photo.hint")}
            >
              {visionAvailable ? null : (
                <Alert>
                  <AlertDescription>
                    {t("capture:lanes.photo.errors.visionUnavailable")}
                  </AlertDescription>
                </Alert>
              )}
              <div
                className={cn(!visionAvailable && "opacity-60")}
                aria-disabled={!visionAvailable}
              >
                <div
                  {...(visionAvailable ? dropzoneProps : {})}
                  onClick={() => {
                    if (visionAvailable) fileInputRef.current?.click();
                  }}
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
                    "flex cursor-pointer flex-col items-center gap-2 rounded-lg border border-dashed border-(--border-strong) bg-(--surface-inset) px-5 py-8 text-center transition-colors",
                    dragActive && "border-primary bg-primary/5",
                    !visionAvailable && "pointer-events-none",
                  )}
                >
                  <Camera
                    aria-hidden
                    className="size-[22px] text-(--text-muted)"
                  />
                  <span className="type-ui text-foreground">
                    {dragActive
                      ? t("capture:lanes.photo.dropActive")
                      : t("capture:lanes.photo.drop")}
                  </span>
                  <span className="type-meta text-(--text-muted)">
                    {t("capture:lanes.photo.subtitle")}
                  </span>
                </div>
              </div>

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
              <div className="flex items-center gap-3">
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={!visionAvailable || photoPending}
                >
                  <ImagePlus data-icon="inline-start" />
                  {photos.length > 0
                    ? t("capture:lanes.photo.addMore")
                    : t("capture:lanes.photo.browse")}
                </Button>
                <span className="font-mono text-[11px] text-(--text-subtle)">
                  {t("capture:lanes.photo.count", { count: photos.length })}
                </span>
              </div>

              {photos.length > 0 ? (
                <ul className="grid grid-cols-4 gap-2">
                  {photos.map((photo, i) => (
                    <li key={photo.id} className="group relative aspect-square">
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
            </LanePanel>
            <LaneFooter left={translateToggle("capture-translate-photo")}>
              <LaneSubmit
                disabled={photos.length === 0 || !visionAvailable}
                pendingLabel={t("capture:lanes.photo.queueing")}
              >
                {t("capture:lanes.photo.queue", { count: photos.length })}
              </LaneSubmit>
            </LaneFooter>
          </form>
        </TabsContent>

        {/* ---- Lane 4: start blank ---- */}
        <TabsContent value="blank">
          <form action={() => onOpenEditor(blankTitle.trim())}>
            <LanePanel
              title={t("capture:lanes.blank.title")}
              hint={t("capture:lanes.blank.text")}
            >
              <Input
                name="title"
                value={blankTitle}
                onChange={(event) => setBlankTitle(event.target.value)}
                placeholder={t("capture:lanes.blank.namePlaceholder")}
                aria-label={t("capture:lanes.blank.namePlaceholder")}
                className="h-[42px] sm:h-[34px]"
              />
            </LanePanel>
            <LaneFooter
              left={
                <span className="type-meta text-(--text-subtle)">
                  {t("capture:lanes.blank.footnote")}
                </span>
              }
            >
              <Button type="submit" className="w-full sm:w-auto">
                <PencilLine data-icon="inline-start" />
                {t("capture:lanes.blank.open")}
              </Button>
            </LaneFooter>
          </form>
        </TabsContent>
      </Tabs>
    </div>
  );
}

function LaneTab({
  value,
  icon,
  label,
}: {
  value: Lane;
  icon: React.ReactNode;
  label: string;
}) {
  return (
    <TabsTrigger
      value={value}
      className="min-h-[46px] gap-2 rounded-md px-2.5 text-(--text-muted) sm:min-h-[38px] data-active:border-(--primary-soft-border) data-active:bg-(--primary-soft) data-active:text-(--crust-200) dark:data-active:border-(--primary-soft-border) dark:data-active:bg-(--primary-soft) dark:data-active:text-(--crust-200)"
    >
      {icon}
      {label}
    </TabsTrigger>
  );
}

/** The body of one lane: heading, hint, then the lane's own field(s). */
function LanePanel({
  title,
  hint,
  children,
}: {
  title: string;
  hint: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-4 p-4 sm:min-h-[286px] sm:p-5">
      <div className="flex flex-col gap-1">
        <span className="type-ui text-base font-semibold text-(--text-strong)">
          {title}
        </span>
        <span className="type-meta text-(--text-muted) text-pretty">
          {hint}
        </span>
      </div>
      {children}
    </div>
  );
}

/** The shared bottom rail: one toggle (or note) left, one action right. */
function LaneFooter({
  left,
  children,
}: {
  left: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3 border-t border-(--border-subtle) bg-black/10 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-5">
      {left}
      {children}
    </div>
  );
}

function LaneError({ message }: { message: string | null }) {
  if (message === null) return null;
  return (
    <p role="alert" className="text-xs font-medium text-destructive">
      {message}
    </p>
  );
}

function LaneSubmit({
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
    <Button
      type="submit"
      disabled={disabled || pending}
      className="w-full sm:w-auto"
    >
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
