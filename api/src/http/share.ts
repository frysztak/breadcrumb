import multipart from "@fastify/multipart";
import type { FastifyInstance, FastifyReply } from "fastify";

import { db } from "../db/client.js";
import { resolveIdentity } from "../domain/auth/identity.js";
import {
  createCaptureJob,
  createUrlCaptureJob,
} from "../domain/capture/ingest.js";
import {
  createUploadJob,
  HEIC_UPLOAD_ERROR,
  MAX_UPLOAD_BYTES,
  MAX_UPLOAD_FILES,
  type UploadFilePart,
} from "../domain/capture/upload.js";
import type { BlobStore } from "../storage/blob-store.js";

/**
 * PWA share target (breadcrumb-2dn.15, TECH_DESIGN T11, UI_DESIGN §8.2).
 * Plain Fastify, multipart — the OS share sheet POSTs here once the app is
 * INSTALLED (the web manifest declares `share_target.action = "/share"`).
 *
 * The manifest params arrive as multipart parts: text fields `title`,
 * `text`, `url`, and file parts `files` (image/*). Priority mirrors the
 * capture screen: files > url > text. Some Android sources (notably
 * Instagram) deliver a shared link in `text`; exact HTTP(S) text is promoted
 * to a URL before the text fallback is considered.
 *
 *   files        → createUploadJob (the exact core POST /api/upload uses)
 *   url          → createUrlCaptureJob (ingest-time dedupe, 2dn.18)
 *   text/title   → createCaptureJob inputKind text (structure step)
 *
 * Two response modes, one route:
 *   - Browser navigation (no query flag): 303 → /share/ack?jobId=… so the
 *     installed app's window lands on the acknowledgement screen.
 *   - Service-worker forwarding (?respond=json): 200 { importJobId } — the
 *     SW then answers the navigation itself with a 303 to the ack screen.
 *     (A fetch with redirect:"manual" cannot read a same-origin
 *     opaqueredirect Location header, so the SW needs the id in the body.)
 *
 * Auth: the share POST arrives from the installed app's origin, so the
 * session cookie rides along (resolveIdentity). Unauthenticated shares
 * redirect to /login — the payload cannot be replayed after sign-in.
 *
 * Failures redirect to the ack screen with an error code the page renders
 * as a friendly message — a raw JSON 4xx would be the only thing visible in
 * the freshly-opened app window. The ack error codes are a closed set
 * (see web/src/routes/share.ack.tsx): too-many, too-large, unsupported,
 * heic, no-input, server.
 */

export interface ShareRoutesOptions {
  store: BlobStore;
  /** Test seams; default to the real ingest writes. */
  createJob?: typeof createCaptureJob;
  createUrlJob?: typeof createUrlCaptureJob;
}

/** The ack screen's closed set of error codes (web share namespace). */
type ShareErrorCode =
  "too-many" | "too-large" | "unsupported" | "heic" | "no-input" | "server";

const MAX_TEXT_BYTES = 200_000; // matches capture.fromText

export async function shareRoutes(
  app: FastifyInstance,
  options: ShareRoutesOptions,
): Promise<void> {
  const { store } = options;

  await app.register(multipart, {
    limits: {
      fileSize: MAX_UPLOAD_BYTES,
      // Backstop only, NOT the product cap: busboy's filesLimit error races
      // a PrematureCloseError on the destroyed stream (observed: the 5th
      // part surfaces as ERR_STREAM_PREMATURE_CLOSE, not FilesLimitError).
      // The deterministic MAX_UPLOAD_FILES check happens in the handler,
      // which drains every part and counts them itself.
      files: 12,
      fields: 8,
      // Sized for text shares (capture.fromText allows 200 KB) — never let
      // busboy truncate a recipe silently. fieldSize truncation sets
      // part.valueTruncated, which the handler rejects explicitly.
      fieldSize: MAX_TEXT_BYTES,
    },
  });

  // Multipart limit violations surface as thrown FastifyErrors BEFORE the
  // handler reads a single part; convert them into the same ack contract so
  // the app window never shows a bare 413 page. In the service-worker
  // forwarding mode (?respond=json) the same errors become JSON — a 303
  // would resolve to the ack page's HTML and the SW's response.json() would
  // fail, misreporting every rejection as "network".
  app.setErrorHandler((err, req, reply) => {
    const code =
      err instanceof app.multipartErrors.FilesLimitError
        ? "too-many"
        : err instanceof app.multipartErrors.RequestFileTooLargeError
          ? "too-large"
          : err instanceof app.multipartErrors.InvalidMultipartContentTypeError
            ? "unsupported"
            : null;
    if (code === null) return reply.send(err);
    req.log.info(
      { err: err instanceof Error ? err.message : String(err) },
      "share rejected by multipart limits",
    );
    const respondJson =
      String((req.query as Record<string, unknown>)["respond"] ?? "") ===
      "json";
    if (respondJson) {
      return reply
        .code((err as { statusCode?: number }).statusCode ?? 400)
        .send({ error: code });
    }
    return reply.code(303).redirect(shareAckUrl({ error: code }));
  });

  app.post("/share", async (req, reply) => {
    const { user } = await resolveIdentity(req, reply);
    const respondJson =
      String((req.query as Record<string, unknown>)["respond"] ?? "") ===
      "json";
    if (!user) {
      // JSON mode keeps the SW contract machine-readable (the SW maps 401
      // to a /login redirect); browser navigations redirect directly.
      if (respondJson) {
        return reply.code(401).send({ error: "unauthenticated" });
      }
      return reply.code(303).redirect("/login");
    }
    req.log = req.log.child({ userId: user.id });

    // The sticky translate preference (DESIGN §3, UI_DESIGN §8.2): the
    // share sheet has no toggle of its own, so the per-user default — set
    // from the capture screen (auth.setDefaultTranslate) — applies here.
    const translate = user.defaultTranslate;

    // One pass over parts(): file parts are buffered INSIDE the loop (the
    // iterator does not advance until the current file stream is drained —
    // collecting parts unread would stall the request), field parts expose
    // their value directly. Every part is drained even past the cap — an
    // undrained part would stall the request forever — but only the first
    // MAX_UPLOAD_FILES buffers are kept (bounded memory on pathological
    // shares; the plugin's files:12 limit backstops this anyway).
    const files: UploadFilePart[] = [];
    let fileCount = 0;
    const fields: Record<string, string> = {};
    for await (const part of req.parts()) {
      if (part.type === "file") {
        fileCount += 1;
        const buf = await part.toBuffer();
        if (files.length < MAX_UPLOAD_FILES) {
          files.push({
            buf,
            filename: part.filename,
            mime: part.mimetype.toLowerCase(),
          });
        }
      } else {
        // The OS may send a field once per param; last value wins.
        if (part.valueTruncated) {
          // fieldSize hit (MAX_TEXT_BYTES): importing a silently truncated
          // recipe is worse than refusing the share.
          return redirectToAck(reply, respondJson, { error: "unsupported" });
        }
        fields[part.fieldname] = String(part.value);
      }
    }

    // ---- files ------------------------------------------------------
    if (fileCount > MAX_UPLOAD_FILES) {
      // The vision step's multi-photo cap (2dn.10): a batch the pipeline
      // can never process is rejected before anything is stored.
      return redirectToAck(reply, respondJson, { error: "too-many" });
    }
    if (files.length > 0) {
      const result = await createUploadJob({
        store,
        userId: user.id,
        parts: files,
        translate,
        createJob: options.createJob,
      });
      if (!result.ok) {
        const code: ShareErrorCode =
          result.error === HEIC_UPLOAD_ERROR
            ? "heic"
            : result.status === 413
              ? "too-many"
              : result.status === 500
                ? "server"
                : "unsupported";
        return redirectToAck(reply, respondJson, { error: code });
      }
      if (result.kind !== "capture") {
        // createUploadJob was called in capture mode — defensive branch for
        // the store-only variant, which the share target never uses.
        return redirectToAck(reply, respondJson, { error: "server" });
      }
      return redirectToAck(reply, respondJson, {
        jobId: result.importJobId,
      });
    }

    // ---- url --------------------------------------------------------
    // Some Android share sources (notably Instagram) send a link in the
    // `text` field rather than the manifest's `url` field. Promote an exact
    // HTTP(S) text value to a URL, while keeping actual recipe text on the
    // structure path below.
    const rawUrl = fields["url"]?.trim() ?? "";
    const rawText = fields["text"]?.trim() ?? "";
    const sharedUrl =
      rawUrl !== "" ? rawUrl : isHttpUrl(rawText) ? rawText : "";
    if (sharedUrl !== "") {
      if (!isHttpUrl(sharedUrl)) {
        return redirectToAck(reply, respondJson, { error: "unsupported" });
      }
      const createUrlJob = options.createUrlJob ?? createUrlCaptureJob;
      const { importJobId } = await db.transaction(async (tx) =>
        createUrlJob(tx, {
          userId: user.id,
          url: sharedUrl,
          translate,
        }),
      );
      return redirectToAck(reply, respondJson, { jobId: importJobId });
    }

    // ---- text (fall back to title for page-share "text" gaps) -------
    const rawTitle = fields["title"]?.trim() ?? "";
    const text = rawText !== "" ? rawText : rawTitle;
    if (text !== "") {
      if (Buffer.byteLength(text, "utf8") > MAX_TEXT_BYTES) {
        return redirectToAck(reply, respondJson, { error: "unsupported" });
      }
      const createJob = options.createJob ?? createCaptureJob;
      const importJobId = await db.transaction(async (tx) =>
        createJob(tx, {
          userId: user.id,
          inputKind: "text",
          readerText: text,
          translate,
          step: "structure",
        }),
      );
      return redirectToAck(reply, respondJson, { jobId: importJobId });
    }

    // ---- nothing to import -----------------------------------------
    return redirectToAck(reply, respondJson, { error: "no-input" });
  });
}

/** Rejects anything the fetch step would refuse to request (the fromUrl
 * perimeter check: only http/https — no file://, data:, ftp:// …). */
function isHttpUrl(url: string): boolean {
  if (/\s/.test(url)) return false;
  try {
    const protocol = new URL(url).protocol;
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

function shareAckUrl(payload: {
  jobId?: string;
  error?: ShareErrorCode;
}): string {
  if (payload.jobId !== undefined) {
    return `/share/ack?jobId=${encodeURIComponent(payload.jobId)}`;
  }
  return `/share/ack?error=${encodeURIComponent(payload.error ?? "server")}`;
}

function redirectToAck(
  reply: FastifyReply,
  respondJson: boolean,
  payload: { jobId?: string; error?: ShareErrorCode },
): FastifyReply {
  if (respondJson) {
    // Same shape as POST /api/upload ({ importJobId }) so the SW and any
    // JSON client share one success contract.
    return reply.send(
      payload.jobId !== undefined
        ? { importJobId: payload.jobId }
        : { error: payload.error },
    );
  }
  return reply.code(303).redirect(shareAckUrl(payload));
}
