export type VideoPlatform = "instagram" | "youtube";

export interface VideoSourceMetadata {
  platform: VideoPlatform;
  id: string;
  title: string | null;
  caption: string | null;
  durationSeconds: number | null;
  uploader: string | null;
  uploaderId: string | null;
  channel: string | null;
  hasAudio: boolean;
}

export function parseVideoSourceMetadata(
  value: unknown,
): VideoSourceMetadata | null {
  if (typeof value !== "object" || value === null) return null;
  const candidate = value as Partial<VideoSourceMetadata>;
  if (
    (candidate.platform !== "instagram" && candidate.platform !== "youtube") ||
    typeof candidate.id !== "string" ||
    typeof candidate.hasAudio !== "boolean"
  ) {
    return null;
  }
  return {
    platform: candidate.platform,
    id: candidate.id,
    title: nullableString(candidate.title),
    caption: nullableString(candidate.caption),
    durationSeconds:
      typeof candidate.durationSeconds === "number" &&
      Number.isFinite(candidate.durationSeconds)
        ? candidate.durationSeconds
        : null,
    uploader: nullableString(candidate.uploader),
    uploaderId: nullableString(candidate.uploaderId),
    channel: nullableString(candidate.channel),
    hasAudio: candidate.hasAudio,
  };
}

/** Labelled provenance handed to the structure model and shown in review. */
export function videoReaderText(
  caption: string | null,
  transcript: string | null,
  platform: VideoPlatform = "instagram",
): string | null {
  const sections: string[] = [];
  const cleanCaption = clean(caption);
  const cleanTranscript = clean(transcript);
  if (cleanCaption !== null) {
    const captionLabel =
      platform === "youtube" ? "YouTube description" : "Instagram caption";
    sections.push(`${captionLabel}:\n${cleanCaption}`);
  }
  if (cleanTranscript !== null) {
    sections.push(`Spoken audio transcript:\n${cleanTranscript}`);
  }
  return sections.length === 0 ? null : sections.join("\n\n");
}

function nullableString(value: unknown): string | null {
  return typeof value === "string" ? clean(value) : null;
}

function clean(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === "" ? null : trimmed;
}
