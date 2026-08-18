/**
 * Photo upload helper (breadcrumb-2dn.10). The blob routes (raz.11) are
 * plain Fastify, not tRPC — multipart bytes go straight to /api/upload with
 * the session cookie. Multiple files ride in ONE request and become ONE
 * import job (multi-page card), per the 2dn.10 acceptance criterion.
 */

/** The vision step (2dn.9) sends at most 4 photos in one model call;
 * match that cap client-side so a 5th photo is rejected here, before
 * upload, instead of failing the job in the inbox. */
export const MAX_PHOTOS = 4;
export const MAX_PHOTO_BYTES = 25 * 1024 * 1024; // matches ALLOWED_MIME size cap

/** Mirrors api/src/domain/capture/upload.ts ALLOWED_MIME (image side). */
export const ALLOWED_PHOTO_MIME = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
]);

export interface UploadResponse {
  importJobId: string;
}

/** Client-side inline validation — the server re-checks everything. */
export function photoError(
  file: File,
  t: (key: string, opts?: Record<string, unknown>) => string,
): string | null {
  if (file.size > MAX_PHOTO_BYTES) {
    return t("capture:lanes.photo.errors.oversized", { name: file.name });
  }
  if (file.type === "image/heic") {
    return t("capture:lanes.photo.errors.heic", { name: file.name });
  }
  if (!ALLOWED_PHOTO_MIME.has(file.type)) {
    return t("capture:lanes.photo.errors.unsupported", { name: file.name });
  }
  return null;
}

export async function uploadPhotos(
  files: File[],
  translate: boolean,
): Promise<UploadResponse> {
  const form = new FormData();
  for (const file of files) form.append("file", file, file.name);
  const res = await fetch(`/api/upload?translate=${translate ? "1" : "0"}`, {
    method: "POST",
    body: form,
    credentials: "include",
  });
  if (!res.ok) {
    // 413 (oversized), 400 (bad type), 500 — one generic inline message;
    // the client pre-validation catches the common cases before this.
    throw new Error(`upload failed: HTTP ${res.status}`);
  }
  return (await res.json()) as UploadResponse;
}
