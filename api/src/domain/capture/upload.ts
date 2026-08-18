import { fileTypeFromBuffer } from "file-type";

import { db } from "../../db/client.js";
import { AppError } from "../../errors.js";
import { IMPORT_ERROR_KEYS } from "../../jobs/retry.js";
import {
  needsThumbnail,
  thumbnailJobKey,
  thumbnailTask,
} from "../../jobs/tasks/thumbnail.js";
import type { BlobStore } from "../../storage/blob-store.js";
import { advance } from "../jobs/state.js";
import { createCaptureJob } from "./ingest.js";

/**
 * The image-upload ingest core (raz.11), extracted from the POST /api/upload
 * handler so the PWA share target (2dn.15) reuses ONE implementation: the
 * validate-then-store-then-enqueue contract cannot drift between the two
 * multipart entry points.
 *
 * All parts validate BEFORE anything is stored or enqueued, so a bad second
 * photo can never leave a half-created job. `files` caps the parts per
 * request at the multipart plugin level (over-limit parts are rejected with
 * 413 before a call here); this function re-checks so a caller with looser
 * plugin limits gets the same contract.
 */

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

/** How many photos one upload request may carry (2dn.10). Equal to the
 * vision step's VISION_MAX_IMAGES (2dn.9): a batch the pipeline can never
 * process is rejected HERE with a 413 the caller can show, instead of
 * accepting it (201 + stored blobs) and failing the job seconds later — a
 * stale SPA build or the share-target extension would otherwise write
 * blobs to permanent storage for a job that is doomed by construction. */
export const MAX_UPLOAD_FILES = 4;

export const ALLOWED_MIME = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "video/mp4",
]);

// sharp's Linux bundle has no HEVC decoder (the Docker build probes this),
// so accepting common iPhone HEIC captures would create a job that can never
// produce a thumbnail. Keep this HTTP error explicit rather than pretending
// image/heic is a generally supported image type.
export const HEIC_UPLOAD_ERROR =
  "HEIC photos are not supported by this server. Convert the photo to JPEG or PNG before uploading.";

export interface UploadFilePart {
  buf: Buffer;
  /** Client filename — display only, never used for content decisions. */
  filename: string;
  /** Declared content type; must match the sniffed magic bytes. */
  mime: string;
}

export interface StoredBlobMeta {
  blobId: string;
  sha256: string;
  inputKind: string;
}

export type UploadJobResult =
  | {
      ok: true;
      kind: "capture";
      importJobId: string;
      /** Content-addressed storage results, aligned with the input parts. */
      stored: StoredBlobMeta[];
      inputKind: "image" | "video";
    }
  | {
      ok: true;
      kind: "recipe-image";
      stored: StoredBlobMeta[];
    }
  | {
      ok: false;
      /** HTTP status the multipart route answers with (413/400/500). */
      status: number;
      error: string;
    };

export interface CreateUploadJobInput {
  store: BlobStore;
  userId: string;
  parts: UploadFilePart[];
  translate: boolean;
  /**
   * "capture" (default) stores the blobs and creates ONE import job carrying
   * them all; "recipe-image" stores image blobs only and returns their ids
   * (the recipe editor's image picker path).
   */
  mode?: "capture" | "recipe-image";
  /** Test seam; defaults to the real ingest write. */
  createJob?: typeof createCaptureJob;
}

/**
 * Validates a multipart image/video batch, stores every blob, and — in
 * capture mode — creates ONE import job carrying them all (in order).
 * Returns a discriminated result — HTTP concerns (the 201 body, the 303
 * share redirect) stay in the routes.
 */
export async function createUploadJob(
  input: CreateUploadJobInput,
): Promise<UploadJobResult> {
  const { store, userId, parts, translate } = input;
  const mode = input.mode ?? "capture";
  const createJob = input.createJob ?? createCaptureJob;

  if (parts.length === 0) {
    return {
      ok: false,
      status: 400,
      error: "multipart file field 'file' is required",
    };
  }
  if (parts.length > MAX_UPLOAD_FILES) {
    return {
      ok: false,
      status: 413,
      error: `too many files (max ${MAX_UPLOAD_FILES})`,
    };
  }

  const validated: UploadFilePart[] = [];
  let hasVideo = false;
  let hasImage = false;
  for (const part of parts) {
    if (part.buf.length === 0) {
      return { ok: false, status: 400, error: "empty file" };
    }
    if (part.mime === "image/heic") {
      return { ok: false, status: 400, error: HEIC_UPLOAD_ERROR };
    }
    if (!ALLOWED_MIME.has(part.mime)) {
      return {
        ok: false,
        status: 400,
        error: `unsupported content type: ${part.mime}`,
      };
    }
    // Sanity: reject a declared type the bytes don't back. Never trust the
    // client filename — input_ref is display-only.
    const sniffed = await fileTypeFromBuffer(part.buf);
    if (sniffed === undefined || sniffed.mime !== part.mime) {
      return {
        ok: false,
        status: 400,
        error: "file content does not match declared content type",
      };
    }
    validated.push(part);
    if (part.mime.startsWith("video/")) hasVideo = true;
    else hasImage = true;
  }

  // A mixed image+video request is refused BEFORE anything is stored: the
  // whole job would fail fast as video (2dn.1 semantics), stranding every
  // valid image blob on a permanently-dead row with no cleanup path. An
  // all-video request keeps the accepted-and-stored fail-fast behaviour
  // (the blobs survive for when video import lands); only the mix is
  // destructive, and only the mix is refused.
  if (hasVideo && hasImage) {
    return {
      ok: false,
      status: 400,
      error: "cannot mix video and image files in one upload",
    };
  }
  if (mode === "recipe-image" && hasVideo) {
    return {
      ok: false,
      status: 400,
      error: "recipe image uploads must contain images only",
    };
  }

  // Each put finishes filesystem/S3 I/O BEFORE its short row/enqueue
  // transaction begins. Keep registrations sequential: DATABASE_POOL_MAX=1
  // is a supported deployment/test configuration, and parallel transactions
  // on one connection cannot make progress. No transaction spans byte I/O.
  const stored: StoredBlobMeta[] = [];
  for (const { buf, mime } of validated) {
    const result = await store.put(buf, mime, {
      afterRow: async (tx, blob) => {
        if (!needsThumbnail(blob.mime, blob.thumbKey)) return;
        await thumbnailTask.enqueue(
          tx,
          { blobId: blob.id },
          { jobKey: thumbnailJobKey(blob.id) },
        );
      },
    });
    stored.push({
      blobId: result.id,
      sha256: result.sha256,
      inputKind: mime.startsWith("video/") ? "video" : "image",
    });
  }

  if (mode === "recipe-image") {
    return { ok: true, kind: "recipe-image", stored };
  }

  const inputKind: "image" | "video" = stored.some(
    (s) => s.inputKind === "video",
  )
    ? "video"
    : "image";

  try {
    const importJobId = await db.transaction(async (tx) => {
      const id = await createJob(tx, {
        userId,
        inputKind,
        // Display only — the first photo's name stands for the batch.
        inputRef: validated[0]!.filename,
        blobId: stored[0]!.blobId,
        blobs: stored.map((s) => s.blobId),
        translate,
        // image -> the vision_extract task (vision transcription, 2dn.9);
        // video -> no task: the row is failed immediately below instead.
        step: inputKind === "video" ? null : "vision_extract",
      });
      if (inputKind === "video") {
        // Fail fast IN the same transaction: the row is created and marked
        // failed together, so the inbox can never show a queued video job.
        await advance(tx, id, {
          status: "failed",
          error: JSON.stringify({
            key: IMPORT_ERROR_KEYS.videoUnavailable,
            text: "Video import is not available yet.",
          }),
        });
      }
      return id;
    });
    return { ok: true, kind: "capture", importJobId, stored, inputKind };
  } catch (err) {
    // The defensive "insert returned no row" guard in the ingest write:
    // keep the curated 500 body (as the pre-refactor upload route sent)
    // instead of letting an AppError hit Fastify's default error handler.
    if (err instanceof AppError && err.appCode === "INTERNAL") {
      return {
        ok: false,
        status: 500,
        error: "failed to create import job",
      };
    }
    throw err;
  }
}
