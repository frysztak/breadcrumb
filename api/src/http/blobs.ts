import multipart from "@fastify/multipart";
import { eq } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import { db } from "../db/client.js";
import { blobs } from "../db/schema/index.js";
import { createCaptureJob } from "../domain/capture/ingest.js";
import { resolveIdentity } from "../domain/auth/identity.js";
import type { BlobRange, BlobStore } from "../storage/blob-store.js";
import {
  ALLOWED_MIME,
  createUploadJob,
  MAX_UPLOAD_BYTES,
  MAX_UPLOAD_FILES,
} from "../domain/capture/upload.js";

/**
 * Blob HTTP routes (raz.11). Plain Fastify, NOT tRPC — tRPC is bad at bytes
 * (TECH_DESIGN T5). All three routes authorise with the shared identity
 * resolution (session cookie or capture-scoped API token).
 *
 *   POST /api/upload        multipart (≤25 MB per file, up to 4 files),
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
 *
 * The validate/store/job-creation core lives in domain/capture/upload.ts
 * (createUploadJob) and is shared verbatim with the PWA share target
 * (http/share.ts, 2dn.15).
 */

export interface BlobRoutesOptions {
  store: BlobStore;
  /** Override the ingest write (test seam; defaults to createCaptureJob). */
  createJob?: typeof createCaptureJob;
}

// Shared with the fetch step's image download (2dn.2 step 5): the job runner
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

    // The capture translate toggle (DESIGN §3, 2dn.10) rides the query
    // string — the multipart body is file parts only, and a mixed
    // field/file body would stall the files() iterator. Absent => true
    // (the pre-toggle uploads and the share-target extension keep the
    // default).
    const rawTranslate = String(
      (req.query as Record<string, unknown>)["translate"] ?? "1",
    ).toLowerCase();
    const translate = !["0", "false", "no", "off"].includes(rawTranslate);

    const result = await createUploadJob({
      store,
      userId: user.id,
      parts,
      translate,
      mode: isRecipeImageUpload ? "recipe-image" : "capture",
      createJob: options.createJob,
    });
    if (!result.ok) {
      return reply.code(result.status).send({ error: result.error });
    }

    if (result.kind === "recipe-image") {
      return reply
        .code(201)
        .send({ blobIds: result.stored.map(({ blobId }) => blobId) });
    }

    req.log.info(
      {
        importJobId: result.importJobId,
        count: result.stored.length,
        sha256s: result.stored.map((s) => s.sha256),
        inputKind: result.inputKind,
      },
      "upload stored",
    );
    return reply.code(201).send({ importJobId: result.importJobId });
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
