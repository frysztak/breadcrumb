import multipart from "@fastify/multipart";
import { eq } from "drizzle-orm";
import { fileTypeFromBuffer } from "file-type";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import { db } from "../db/client.js";
import { blobs, importJobs } from "../db/schema/index.js";
import { resolveIdentity } from "../domain/auth/identity.js";
import type { BlobRange, BlobStore } from "../storage/blob-store.js";

/**
 * Blob HTTP routes (raz.11). Plain Fastify, NOT tRPC — tRPC is bad at bytes
 * (TECH_DESIGN T5). All three routes authorise with the shared identity
 * resolution (session cookie or capture-scoped API token).
 *
 *   POST /api/upload        multipart (≤25 MB), magic-byte-validated, creates
 *                           an import_jobs row, returns { importJobId }
 *   GET  /api/blobs/:id     authorised stream, immutable cache headers,
 *                           Range support (video)
 *   GET  /api/blobs/:id/thumb  serves thumb_key when present; 404 when absent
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
}

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

const ALLOWED_MIME = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/heic",
  "video/mp4",
]);

export async function blobRoutes(
  app: FastifyInstance,
  options: BlobRoutesOptions,
): Promise<void> {
  const { store } = options;

  await app.register(multipart, {
    limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
  });

  app.post("/api/upload", async (req, reply) => {
    const { user } = await resolveIdentity(req, reply);
    if (!user) return unauthorized(reply);
    req.log = req.log.child({ userId: user.id });

    const file = await req.file();
    if (!file) {
      return reply
        .code(400)
        .send({ error: "multipart file field 'file' is required" });
    }

    const buf = await file.toBuffer();
    if (buf.length === 0) {
      return reply.code(400).send({ error: "empty file" });
    }

    const declared = file.mimetype.toLowerCase();
    if (!ALLOWED_MIME.has(declared)) {
      return reply
        .code(400)
        .send({ error: `unsupported content type: ${declared}` });
    }

    // Sanity: reject a declared type the bytes don't back. Never trust the
    // client filename — input_ref is display-only.
    const sniffed = await fileTypeFromBuffer(buf);
    if (sniffed === undefined || sniffed.mime !== declared) {
      return reply
        .code(400)
        .send({ error: "file content does not match declared content type" });
    }

    const { id: blobId, sha256 } = await store.put(buf, declared);
    const inputKind = declared.startsWith("video/") ? "video" : "image";

    const [job] = await db
      .insert(importJobs)
      .values({
        createdByUserId: user.id,
        inputKind,
        inputRef: file.filename,
        blobId,
      })
      .returning({ id: importJobs.id });
    if (job === undefined) {
      return reply.code(500).send({ error: "failed to create import job" });
    }

    req.log.info({ importJobId: job.id, sha256 }, "upload stored");
    return reply.code(201).send({ importJobId: job.id });
  });

  app.get<{ Params: { id: string } }>(
    "/api/blobs/:id",
    async (req, reply) => {
      const { user } = await resolveIdentity(req, reply);
      if (!user) return unauthorized(reply);

      const [row] = await db
        .select()
        .from(blobs)
        .where(eq(blobs.id, req.params.id))
        .limit(1);
      if (!row) return notFound(reply);
      return sendBlob(reply, store, row.backendKey, row.size, row.mime, req);
    },
  );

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
  const end =
    endRaw === ""
      ? size - 1
      : Math.min(Number(endRaw), size - 1);
  if (end < start) return null;
  return { start, end };
}
