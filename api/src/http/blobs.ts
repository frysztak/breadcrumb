import multipart from "@fastify/multipart";
import { eq } from "drizzle-orm";
import { fileTypeFromBuffer } from "file-type";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import { db } from "../db/client.js";
import { blobs } from "../db/schema/index.js";
import { createCaptureJob } from "../domain/capture/ingest.js";
import { advance } from "../domain/jobs/state.js";
import { resolveIdentity } from "../domain/auth/identity.js";
import { AppError } from "../errors.js";
import { IMPORT_ERROR_KEYS } from "../jobs/retry.js";
import type { BlobRange, BlobStore } from "../storage/blob-store.js";

/**
 * Blob HTTP routes (raz.11). Plain Fastify, NOT tRPC — tRPC is bad at bytes
 * (TECH_DESIGN T5). All three routes authorise with the shared identity
 * resolution (session cookie or capture-scoped API token).
 *
 *   POST /api/upload        multipart (≤25 MB per file, up to 5 files),
 *                           magic-byte-validated. Default uploads create ONE
 *                           import_jobs row; `?purpose=recipe-image` stores
 *                           image blobs only and returns { blobIds }.
 *   GET  /api/blobs/:id     authorised stream, immutable cache headers,
 *                           Range support (video)
 *   GET  /api/blobs/:id/thumb  serves thumb_key when present; 404 when absent
 *
 * Image uploads queue the vision task (imports.vision_extract — the T6
 * "fetch (image)" step, breadcrumb-2dn.9). Video uploads are
 * ACCEPTED and stored (the blob is kept) but the pipeline cannot process
 * them yet, so the job row is failed immediately in the same transaction
 * with a "video import is not available yet" message — no task is ever
 * scheduled. The row survives for history; jobs.retry refuses it (no
 * retryable step), which is exactly right for an unavailable feature.
 *
 * The route paths carry the /api prefix (consistently with the blobs routes
 * and the dev proxy's /api short-circuit); the issue sketch wrote "/upload"
 * loosely.
 *
 * Sanity rules: the declared mime must match the sniffed magic bytes
 * (file-type) — a .exe renamed to .jpg is rejected. The client filename is
 * stored on import_jobs.input_ref for DISPLAY ONLY and must be escaped in
 * the UI; it is never used for content decisions.
 */

export interface BlobRoutesOptions {
  store: BlobStore;
  /** Override the ingest write (test seam; defaults to createCaptureJob). */
  createJob?: typeof createCaptureJob;
}

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

/** How many photos one upload request may carry (2dn.10). Equal to the
 * vision step's VISION_MAX_IMAGES (2dn.9): a batch the pipeline can never
 * process is rejected HERE with a 413 the caller can show, instead of
 * accepting it (201 + stored blobs) and failing the job seconds later — a
 * stale SPA build or the share-target extension would otherwise write
 * blobs to permanent storage for a job that is doomed by construction. */
const MAX_UPLOAD_FILES = 4;

const ALLOWED_MIME = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/heic",
  "video/mp4",
]);

// Shared with the fetch step's image download (2dn.2 step 5): the worker
// path must honour the same size/mime limits as the upload route.
export { MAX_UPLOAD_BYTES, ALLOWED_MIME };

export async function blobRoutes(
  app: FastifyInstance,
  options: BlobRoutesOptions,
): Promise<void> {
  const { store } = options;

  await app.register(multipart, {
    limits: { fileSize: MAX_UPLOAD_BYTES, files: MAX_UPLOAD_FILES },
  });

  app.post("/api/upload", async (req, reply) => {
    const { user } = await resolveIdentity(req, reply);
    if (!user) return unauthorized(reply);
    req.log = req.log.child({ userId: user.id });

    const isRecipeImageUpload =
      String((req.query as Record<string, unknown>).purpose ?? "") ===
      "recipe-image";

    // Multi-photo capture (2dn.10): every part is stored as its own blob;
    // ALL parts must validate before anything is stored or enqueued, so a
    // bad second photo can never leave a half-created job. `files` caps the
    // parts per request (the multipart plugin rejects over-limit parts with
    // 413 before this loop sees them).
    //
    // The part's buffer is consumed INSIDE the loop: the multipart iterator
    // does not advance to the next part until the current file stream is
    // drained — collecting parts unread would stall the request.
    const parts: { buf: Buffer; filename: string; mime: string }[] = [];
    for await (const part of req.files()) {
      parts.push({
        buf: await part.toBuffer(),
        filename: part.filename,
        mime: part.mimetype.toLowerCase(),
      });
    }
    if (parts.length === 0) {
      return reply
        .code(400)
        .send({ error: "multipart file field 'file' is required" });
    }

    const validated: { buf: Buffer; filename: string; mime: string }[] = [];
    let hasVideo = false;
    let hasImage = false;
    for (const part of parts) {
      if (part.buf.length === 0) {
        return reply.code(400).send({ error: "empty file" });
      }

      if (!ALLOWED_MIME.has(part.mime)) {
        return reply
          .code(400)
          .send({ error: `unsupported content type: ${part.mime}` });
      }

      // Sanity: reject a declared type the bytes don't back. Never trust the
      // client filename — input_ref is display-only.
      const sniffed = await fileTypeFromBuffer(part.buf);
      if (sniffed === undefined || sniffed.mime !== part.mime) {
        return reply
          .code(400)
          .send({ error: "file content does not match declared content type" });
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
      return reply
        .code(400)
        .send({ error: "cannot mix video and image files in one upload" });
    }
    if (isRecipeImageUpload && hasVideo) {
      return reply
        .code(400)
        .send({ error: "recipe image uploads must contain images only" });
    }

    // Store all blobs, then create ONE job carrying them all (in order).
    // The blobs are content-addressed: re-uploads dedupe to the same row
    // (findOrCreateBlobRow owns the concurrent-identical-bytes race). The
    // writes are independent, so they run in parallel — Promise.all keeps
    // the result order aligned with the parts, which is what position 0..N
    // in import_job_blobs means.
    const stored: { blobId: string; sha256: string; inputKind: string }[] =
      await Promise.all(
        validated.map(async ({ buf, mime }) => {
          const { id: blobId, sha256 } = await store.put(buf, mime);
          return {
            blobId,
            sha256,
            inputKind: mime.startsWith("video/") ? "video" : "image",
          };
        }),
      );

    if (isRecipeImageUpload) {
      return reply
        .code(201)
        .send({ blobIds: stored.map(({ blobId }) => blobId) });
    }

    const createJob = options.createJob ?? createCaptureJob;
    // The capture translate toggle (DESIGN §3, 2dn.10) rides the query
    // string — the multipart body is file parts only, and a mixed
    // field/file body would stall the files() iterator. Absent => true
    // (the pre-toggle uploads and the share-target extension keep the
    // default).
    const rawTranslate = String(
      (req.query as Record<string, unknown>)["translate"] ?? "1",
    ).toLowerCase();
    const translate = !["0", "false", "no", "off"].includes(rawTranslate);
    let importJobId: string;
    try {
      importJobId = await db.transaction(async (tx) => {
        const inputKind = stored.some((s) => s.inputKind === "video")
          ? "video"
          : "image";
        const id = await createJob(tx, {
          userId: user.id,
          inputKind,
          // Display only — the first photo's name stands for the batch.
          inputRef: validated[0].filename,
          blobId: stored[0].blobId,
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
    } catch (err) {
      // The defensive "insert returned no row" guard in the ingest write:
      // keep the curated 500 body (as the pre-refactor upload route sent)
      // instead of letting an AppError hit Fastify's default error handler.
      if (err instanceof AppError && err.appCode === "INTERNAL") {
        return reply.code(500).send({ error: "failed to create import job" });
      }
      throw err;
    }

    req.log.info(
      {
        importJobId,
        count: stored.length,
        sha256s: stored.map((s) => s.sha256),
        inputKind: stored.some((s) => s.inputKind === "video")
          ? "video"
          : "image",
      },
      "upload stored",
    );
    return reply.code(201).send({ importJobId });
  });

  app.get<{ Params: { id: string } }>("/api/blobs/:id", async (req, reply) => {
    const { user } = await resolveIdentity(req, reply);
    if (!user) return unauthorized(reply);

    const [row] = await db
      .select()
      .from(blobs)
      .where(eq(blobs.id, req.params.id))
      .limit(1);
    if (!row) return notFound(reply);
    return sendBlob(reply, store, row.backendKey, row.size, row.mime, req);
  });

  app.get<{ Params: { id: string } }>(
    "/api/blobs/:id/thumb",
    async (req, reply) => {
      const { user } = await resolveIdentity(req, reply);
      if (!user) return unauthorized(reply);

      const [row] = await db
        .select()
        .from(blobs)
        .where(eq(blobs.id, req.params.id))
        .limit(1);
      // Explicit 404, never a redirect to the full image: the UI must be
      // able to distinguish "no thumbnail yet" from "follow this".
      if (!row || row.thumbKey === null) return notFound(reply);
      // The thumbnail is its own blob (raz.15 sharp job): serve its own
      // size/mime — the original's Content-Length/Type would corrupt the
      // stream and mislabel the bytes.
      const meta = await store.head(row.thumbKey);
      if (meta === null) return notFound(reply);
      return sendBlob(reply, store, row.thumbKey, meta.size, meta.mime, req);
    },
  );
}

function unauthorized(reply: FastifyReply) {
  return reply.code(401).send({ error: "unauthorized" });
}

function notFound(reply: FastifyReply) {
  return reply.code(404).send({ error: "Not Found" });
}

/**
 * Streams a stored key with the content-addressed cache policy (safe to
 * cache immutably) and optional Range support for video playback.
 */
async function sendBlob(
  reply: FastifyReply,
  store: BlobStore,
  backendKey: string,
  size: number,
  mime: string,
  req: FastifyRequest,
) {
  const range = parseRange(req.headers.range, size);

  reply
    .header("Content-Type", mime)
    .header("Cache-Control", "private, max-age=31536000, immutable")
    .header("Accept-Ranges", "bytes");

  const stream = range
    ? await store.get(backendKey, range)
    : await store.get(backendKey);
  if (stream === null) return notFound(reply);

  if (range) {
    reply
      .code(206)
      .header("Content-Range", `bytes ${range.start}-${range.end}/${size}`)
      .header("Content-Length", String(range.end - range.start + 1));
  } else {
    reply.code(200).header("Content-Length", String(size));
  }
  return reply.send(stream);
}

/** Parses a single-range "bytes=..." header into an inclusive BlobRange. */
export function parseRange(
  header: string | undefined,
  size: number,
): BlobRange | null {
  if (header === undefined) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return null;
  const [, startRaw, endRaw] = match;
  if (startRaw === "" && endRaw === "") return null;

  if (startRaw === "") {
    // Suffix form "bytes=-N": the last N bytes.
    const suffix = Number(endRaw);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return null;
    const start = Math.max(0, size - suffix);
    return { start, end: size - 1 };
  }

  const start = Number(startRaw);
  if (!Number.isSafeInteger(start) || start < 0 || start >= size) return null;
  const end = endRaw === "" ? size - 1 : Math.min(Number(endRaw), size - 1);
  if (end < start) return null;
  return { start, end };
}
