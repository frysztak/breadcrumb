/**
 * The REAL imports.fetch task (breadcrumb-2dn.2, TECH_DESIGN T6 "fetch
 * (web)"): fetch the page, get the best available representation of it,
 * produce the sources row, and chain to structure. Registered in
 * jobs/tasks/index.ts — the stub loop in imports.ts skips "fetch".
 *
 *   jsonld_clean  -> the node maps deterministically for provenance and
 *                    image discovery, but structure still sends the raw node
 *                    to the LLM with reader text when available.
 *   jsonld_ragged -> raw node and any extracted reader text are persisted;
 *                    structure sends both to the LLM. Only when the node
 *                    carries no recipe body does the page fall through to
 *                    reader_text.
 *   reader_text   -> readability text persisted (sources.reader_text); sparse
 *                    structured metadata is retained and scoped DOM lists
 *                    missed by Readability are appended for the LLM.
 *
 * Image inputs do NOT start here: the upload route enqueues
 * imports.vision_extract (breadcrumb-2dn.9) — the T6 "fetch (image)"
 * step — which persists its draft the same way the structure step does.
 * PRE-2dn.9 rows are the exception: image captures written before vision
 * import shipped carry step "fetch" (their failure message was the old
 * imageUnavailable key), so a retry from the inbox re-enqueues THIS task.
 * Those are chained onward to vision_extract rather than failed — a retry
 * that now CAN succeed must not be turned into a permanent, internal-looking
 * error. Text/video jobs that get here are still a corrupted step.
 *
 * The outcome class is recorded on the job row (import_jobs.extraction_path)
 * in the SAME transaction as the sources row — the eval harness (2dn.17)
 * attributes each capture to its path without re-deriving it from the
 * sources columns.
 */

import { parseHTML } from "linkedom";
import { createHash } from "node:crypto";
import sharp from "../../sharp.js";
import { eq } from "drizzle-orm";

import { db } from "../../db/client.js";
import { importJobs, sources, sourceImages } from "../../db/schema/index.js";
import { chain } from "../../domain/jobs/state.js";
import { needsThumbnail, thumbnailJobKey, thumbnailTask } from "./thumbnail.js";
import {
  extractRecipeNode,
  hasRecipeBody,
  imageUrlsOf,
  mapRecipeNode,
} from "../../domain/import/jsonld.js";
import {
  discoverImageCandidates,
  type ImageCandidate,
} from "../../domain/import/images.js";
import { downloadImage, fetchPage } from "../../domain/import/fetch-page.js";
import { extractReaderTextFromDocument } from "../../domain/import/reader.js";
import { IMPORT_ERROR_KEYS, PermanentError, runImportStep } from "../retry.js";
import { config } from "../../config.js";
import { logger } from "../../logger.js";
import { defineTask } from "../index.js";
import { importJobPayloadSchema, loadImportJob } from "./imports.js";

/** How many page images the fetch step downloads at most. */
export const MAX_IMAGES_PER_PAGE = 5;

defineTask({
  name: "imports.fetch",
  schema: importJobPayloadSchema,
  run: async ({ payload, helpers }) => {
    await runImportStep({
      jobId: payload.importJobId,
      helpers,
      run: async () => {
        const job = await loadImportJob(payload.importJobId);

        switch (job.inputKind) {
          case "url":
            return runWebFetch(payload.importJobId, job.inputRef);
          case "image": {
            // Legacy retry path (see header): rows written before 2dn.9
            // still carry step "fetch". Hand them to the vision step — it
            // re-reads the blobs and transcribes, or fails with a
            // user-readable vision message (never a keyless permanent).
            await db.transaction(async (tx) => {
              await chain(tx, payload.importJobId, "vision_extract", {
                importJobId: payload.importJobId,
              });
            });
            return;
          }
          case "text":
          case "video":
            // Text captures start at structure, video fails at ingest — a
            // job that gets here has a corrupted step.
            throw new PermanentError(
              `fetch step cannot run for input_kind ${job.inputKind}`,
            );
        }
      },
    });
  },
});

/**
 * The web-fetch body: fetch -> extract -> classify -> sources row -> chain.
 * Everything network-y happens OUTSIDE the DB transaction; the transaction
 * persists the sources rows and chains to structure atomically (T6).
 */
async function runWebFetch(
  jobId: string,
  inputRef: string | null,
): Promise<void> {
  if (inputRef === null) {
    throw new PermanentError("this import has no URL to fetch", {
      key: IMPORT_ERROR_KEYS.pageUnavailable,
      params: { status: 0 },
    });
  }

  const allowPrivateNetwork = config.FETCH_ALLOW_PRIVATE_NETWORK;
  const page = await fetchPage(inputRef, { allowPrivateNetwork });

  // Structured data FIRST (T6): JSON-LD, then microdata. The RAW node is
  // persisted whatever happens — re-extraction after a prompt change needs
  // no re-fetch, and it is the eval corpus's input. The DOM is parsed ONCE;
  // Readability runs on a clone so sparse microdata can remain a DOM anchor
  // for recovering unmarked recipe lists from the original document.
  const { document } = parseHTML(page.html);
  const structured = extractRecipeNode(document);
  const reader = extractReaderTextFromDocument(document, {
    recipeRoot: structured?.root,
  });
  const sha256 = sha256Hex(page.html);
  const mapped =
    structured === null ? null : mapRecipeNode(structured.node, page.finalUrl);
  const structuredImageUrls =
    structured === null
      ? []
      : imageUrlsOf(structuredImageValue(structured.node), page.finalUrl);
  const imageCandidates = discoverImageCandidates(document, page.finalUrl, {
    imageUrls: mapped?.imageUrls ?? structuredImageUrls,
    contentRoot: reader?.root,
    recipeRoot: structured?.root,
  });

  if (structured !== null) {
    if (mapped !== null) {
      // Download images BEFORE the tx (blob store + network), then persist
      // everything atomically. The mapped draft remains useful for image
      // discovery and provenance; structure also receives the raw node.
      const images = await downloadPageImages(
        imageCandidates,
        allowPrivateNetwork,
      );
      await db.transaction(async (tx) => {
        const [source] = await tx
          .insert(sources)
          .values({
            kind: "web",
            importJobId: jobId,
            url: page.finalUrl,
            structuredData: structured.node as object,
            mappedData: mapped,
            readerText: reader?.textContent ?? null,
            contentSha256: sha256,
          })
          .returning({ id: sources.id });
        if (source === undefined) {
          throw new Error("sources insert returned no row");
        }
        if (images.length > 0) {
          await tx.insert(sourceImages).values(
            images.map((img, position) => ({
              sourceId: source.id,
              blobId: img.blobId,
              url: img.url,
              position,
            })),
          );
        }
        // Record the outcome class on the job for eval attribution (2dn.17).
        await tx
          .update(importJobs)
          .set({ extractionPath: "jsonld_clean" })
          .where(eq(importJobs.id, jobId));
        await chain(tx, jobId, "structure", { importJobId: jobId });
      });
      logger.info({ jobId, images: images.length }, "fetch: jsonld_clean");
      return;
    }

    // jsonld_ragged: present but not cleanly mappable — the structure step
    // hands both the raw blob and any extracted reader text to the LLM. Only
    // when the node actually carries recipe body: a recipe node with NEITHER
    // ingredients NOR instructions (some themes mark up only name/date;
    // jadlonomia-style) is not usable LLM input — the structure step would
    // return a draft with no ingredients/steps and fail sanitisation as "no
    // recognisable recipe". Those pages fall through to the reader path
    // below, which is the only place the real content (unmarked HTML) lives.
    if (hasRecipeBody(structured.node)) {
      const images = await downloadPageImages(
        imageCandidates,
        allowPrivateNetwork,
      );
      await db.transaction(async (tx) => {
        const [source] = await tx
          .insert(sources)
          .values({
            kind: "web",
            importJobId: jobId,
            url: page.finalUrl,
            structuredData: structured.node as object,
            readerText: reader?.textContent ?? null,
            contentSha256: sha256,
          })
          .returning({ id: sources.id });
        if (source === undefined) {
          throw new Error("sources insert returned no row");
        }
        if (images.length > 0) {
          await tx.insert(sourceImages).values(
            images.map((img, position) => ({
              sourceId: source.id,
              blobId: img.blobId,
              url: img.url,
              position,
            })),
          );
        }
        await tx
          .update(importJobs)
          .set({ extractionPath: "jsonld_ragged" })
          .where(eq(importJobs.id, jobId));
        await chain(tx, jobId, "structure", { importJobId: jobId });
      });
      logger.info({ jobId, images: images.length }, "fetch: jsonld_ragged");
      return;
    }
    logger.info(
      { jobId },
      "fetch: recipe node without body, recovering scoped reader text",
    );
  }

  // Readability fallback on the ALREADY-PARSED document (one parseHTML per
  // page). A sparse microdata root scopes the DOM recovery pass; Readability
  // itself receives a clone because parse() mutates its input document.
  if (reader === null) {
    throw new PermanentError(
      "the page does not contain a recognisable recipe",
      { key: IMPORT_ERROR_KEYS.pageNoRecipe },
    );
  }
  const images = await downloadPageImages(imageCandidates, allowPrivateNetwork);
  await db.transaction(async (tx) => {
    const [source] = await tx
      .insert(sources)
      .values({
        kind: "web",
        importJobId: jobId,
        url: page.finalUrl,
        readerText: reader.textContent,
        structuredData:
          structured === null ? null : (structured.node as object),
        contentSha256: sha256,
      })
      .returning({ id: sources.id });
    if (source === undefined) {
      throw new Error("sources insert returned no row");
    }
    if (images.length > 0) {
      await tx.insert(sourceImages).values(
        images.map((img, position) => ({
          sourceId: source.id,
          blobId: img.blobId,
          url: img.url,
          position,
        })),
      );
    }
    await tx
      .update(importJobs)
      .set({ extractionPath: "reader_text" })
      .where(eq(importJobs.id, jobId));
    await chain(tx, jobId, "structure", { importJobId: jobId });
  });
  logger.info({ jobId, images: images.length }, "fetch: reader_text");
}

function structuredImageValue(node: unknown): unknown {
  if (typeof node !== "object" || node === null) return undefined;
  return (node as Record<string, unknown>).image;
}

/**
 * Downloads discovered image candidates into the blob store (2dn.2 step
 * 5, same size/mime limits as upload). Best-effort per image: a 404, an
 * oversized file, a malformed image, or a non-image skips that URL — a broken
 * image never fails the import. Capped at MAX_IMAGES_PER_PAGE.
 */
async function downloadPageImages(
  candidates: readonly ImageCandidate[],
  allowPrivateNetwork: boolean,
): Promise<{ blobId: string; url: string }[]> {
  if (candidates.length === 0) return [];

  const { blobStore } = await import("../../storage/index.js");
  const store = await blobStore;
  const downloaded: { blobId: string; url: string }[] = [];
  const seenBlobIds = new Set<string>();
  for (const candidate of candidates.slice(0, MAX_IMAGES_PER_PAGE)) {
    try {
      const image = await downloadImage(candidate.url, { allowPrivateNetwork });
      if (image === null) continue;

      const metadata = await sharp(image.buffer, { failOn: "none" }).metadata();
      const width = metadata.width;
      const height = metadata.height;
      if (
        width === undefined ||
        height === undefined ||
        Math.max(width, height) < 300 ||
        width / height < 0.3 ||
        width / height > 3
      ) {
        continue;
      }

      const { id: blobId } = await store.put(image.buffer, image.mime, {
        afterRow: async (tx, blob) => {
          if (!needsThumbnail(blob.mime, blob.thumbKey)) return;
          await thumbnailTask.enqueue(
            tx,
            { blobId: blob.id },
            { jobKey: thumbnailJobKey(blob.id) },
          );
        },
      });
      if (seenBlobIds.has(blobId)) continue;
      seenBlobIds.add(blobId);
      downloaded.push({ blobId, url: image.finalUrl });
    } catch (err) {
      logger.warn(
        { err, url: candidate.url },
        "fetch: image download failed, skipping",
      );
    }
  }
  return downloaded;
}

function sha256Hex(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}
