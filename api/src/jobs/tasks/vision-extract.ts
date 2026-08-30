/**
 * imports.vision_extract (breadcrumb-2dn.9, T6 "fetch (image)"): turn the
 * user's photo(s) into the first durable recipe draft — the vision-model
 * analogue of imports.structure. NO OCR fallback ships: a bad transcription
 * silently poisons the crux layer, so without a configured vision model the
 * job fails fast with a user-readable message (and the capture screen never
 * offers the photo lane).
 *
 * One model call per import: the prepared image(s) ride the user message as
 * content parts, the response is schema-constrained to the shared RecipeDraft
 * plus photo-region metadata, and the draft is persisted through
 * the shared persistDraft() so the downstream pipeline cannot tell a photo
 * import from a URL import.
 *
 * Image prep (sharp): EXIF auto-rotate, downscale the long edge to 1600px,
 * re-encode JPEG q85. The prepared bytes are deterministic, so they live in
 * the content-addressed store as a DERIVATIVE of the source blob
 * (blob_derivatives, purpose "vision-prep"): a retry finds the mapping and
 * skips the re-encode entirely, and a re-uploaded photo (same bytes => same
 * source blob) reuses the same prepared blob across jobs.
 *
 * Cost visibility: the call goes through callStructured(), which records
 * tokens + provider-reported cost when available in ai_usage for every wire
 * call (task "vision").
 */

import { and, asc, eq, like } from "drizzle-orm";
import sharp from "../../sharp.js";
import { z } from "zod";

import { visionSystemPrompt, visionUserText } from "../../ai/prompts/vision.js";
import { callStructured } from "../../ai/structured.js";
import type { AiProvider } from "../../ai/provider.js";
import { config } from "../../config.js";
import { db, type DbTx } from "../../db/client.js";
import {
  blobDerivatives,
  blobs,
  importJobBlobs,
  importJobs,
  sources,
} from "../../db/schema/index.js";
import {
  cropOriginalImage,
  findCvPhotoRegion,
  inspectPreparedPage,
  isUsablePhotoRegion,
  PAGE_CROP_PURPOSE,
  pageCropVariant,
  type PhotoRegion,
} from "../../domain/import/page-crops.js";
import {
  recipeDraftSchema,
  sanitiseRecipeDraft,
  type RecipeDraft,
} from "../../domain/import/schemas.js";
import { AppError } from "../../errors.js";
import type { BlobStore } from "../../storage/blob-store.js";
import { blobStore as defaultBlobStore } from "../../storage/index.js";
import { defineTask } from "../index.js";
import { IMPORT_ERROR_KEYS, PermanentError, runImportStep } from "../retry.js";
import { importJobPayloadSchema, loadImportJob } from "./imports.js";
import { needsThumbnail, thumbnailJobKey, thumbnailTask } from "./thumbnail.js";
import { persistDraft } from "./persist-draft.js";

export { PAGE_CROP_PURPOSE } from "../../domain/import/page-crops.js";

/** Derivative purpose tag for the vision-prepared image (see blobDerivatives). */
export const VISION_PREP_PURPOSE = "vision-prep";
/** Long edge of the prepared image (issue step 2). */
export const VISION_PREP_LONG_EDGE = 1600;
/** JPEG quality of the prepared image (issue step 2). */
export const VISION_PREP_QUALITY = 85;
/** At most this many images go into ONE vision model call (issue step 4). */
export const VISION_MAX_IMAGES = 4;

export const photoRegionSchema = z.object({
  page: z.number().int().min(1),
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  w: z.number().min(0).max(1),
  h: z.number().min(0).max(1),
});

/** Vision's recipe response carries detection metadata alongside the shared
 * recipe draft. The default keeps older providers/fixtures readable while
 * the prompt asks new responses to return the field. */
export const visionOutputSchema = recipeDraftSchema.extend({
  photoRegions: z.array(photoRegionSchema).default([]),
});

export const visionExtractTask = defineTask({
  name: "imports.vision_extract",
  schema: importJobPayloadSchema,
  run: async ({ payload, helpers }) => {
    await runImportStep({
      jobId: payload.importJobId,
      helpers,
      run: () => visionExtractImport(payload.importJobId),
    });
  },
});

/**
 * The vision step's precondition (issue step 1): a configured MODEL_VISION.
 * Absent => the import is UNAVAILABLE — fail immediately with a
 * user-readable message, never retry. Exported for unit tests; production
 * enters via visionExtractImport.
 */
export function requireVisionModel(modelVision: string | undefined): void {
  if (modelVision === undefined) {
    throw new PermanentError(
      "Image import needs a vision model. Ask your instance admin to configure MODEL_VISION.",
      { key: IMPORT_ERROR_KEYS.visionModelNotConfigured },
    );
  }
}

/** Exported for focused database-backed tests; production enters via the task. */
export async function visionExtractImport(
  jobId: string,
  opts: {
    provider?: AiProvider;
    store?: BlobStore;
    /** Test seam: count/observe re-encodes (derivative cache proof). */
    prepare?: (buf: Buffer) => Promise<Buffer>;
  } = {},
): Promise<void> {
  const job = await loadImportJob(jobId);
  requireVisionModel(config.MODEL_VISION);

  const store = opts.store ?? (await defaultBlobStore);
  const sourceBlobs = await loadSourceBlobs(job);
  if (sourceBlobs.length === 0) {
    throw new PermanentError("this import has no photos to read", {
      key: IMPORT_ERROR_KEYS.noPhotosToRead,
    });
  }
  if (sourceBlobs.length > VISION_MAX_IMAGES) {
    throw new PermanentError(
      `this import has ${sourceBlobs.length} photos; image import supports at most ${VISION_MAX_IMAGES}`,
      {
        key: IMPORT_ERROR_KEYS.tooManyPhotos,
        params: { max: VISION_MAX_IMAGES },
      },
    );
  }

  // Prepare (or reuse the cached derivative of) every photo, then build the
  // data URLs for ONE vision call. Provider work happens OUTSIDE the db
  // transaction; only persistence + chaining are transactional (T6).
  const preparedPages = await Promise.all(
    sourceBlobs.map((blob) =>
      prepareVisionPage(store, blob, opts.prepare ?? prepareVisionImage),
    ),
  );

  const result = await draftFromPhotos(
    job,
    preparedPages.map((page) => ({ dataUrl: page.dataUrl })),
    opts.provider,
  );
  const imageBlobIds = await resolvePageImages(
    store,
    preparedPages,
    result.photoRegions,
  );
  await persistVisionDraft(job, sourceBlobs, result.draft, imageBlobIds);
}

/** The ordered source blobs of the capture (import_job_blobs position 0..N;
 * falls back to the legacy single blob_id for pre-2dn.10 rows). */
async function loadSourceBlobs(
  job: typeof importJobs.$inferSelect,
): Promise<Array<{ id: string; sha256: string; backendKey: string }>> {
  const rows = await db
    .select({
      id: blobs.id,
      sha256: blobs.sha256,
      backendKey: blobs.backendKey,
    })
    .from(importJobBlobs)
    .innerJoin(blobs, eq(importJobBlobs.blobId, blobs.id))
    .where(eq(importJobBlobs.importJobId, job.id))
    .orderBy(asc(importJobBlobs.position));
  if (rows.length > 0) return rows;
  if (job.blobId === null) return [];
  const [legacy] = await db
    .select({
      id: blobs.id,
      sha256: blobs.sha256,
      backendKey: blobs.backendKey,
    })
    .from(blobs)
    .where(eq(blobs.id, job.blobId))
    .limit(1);
  return legacy === undefined ? [] : [legacy];
}

/** The prepared and original bytes for one page. Keeping both here avoids
 * downscaling the source again when a crop is persisted. */
interface PreparedVisionPage {
  source: { id: string; backendKey: string };
  original: Buffer;
  prepared: Buffer;
  dataUrl: string;
}

async function prepareVisionPage(
  store: BlobStore,
  source: { id: string; backendKey: string },
  prepare: (buf: Buffer) => Promise<Buffer>,
): Promise<PreparedVisionPage> {
  const original = await readBlobBytes(store, source.backendKey);
  const prepared = await getPreparedVisionBytes(
    store,
    source,
    prepare,
    original,
  );
  return {
    source,
    original,
    prepared,
    dataUrl: `data:image/jpeg;base64,${prepared.toString("base64")}`,
  };
}

/** Returns the prepared image's bytes as a base64 data URL, deriving it
 * once (blob_derivatives cache) and reusing it on retries. Exported for
 * the derivative-cache acceptance test. */
export async function prepareVisionDataUrl(
  store: BlobStore,
  source: { id: string; backendKey: string },
  prepare: (buf: Buffer) => Promise<Buffer>,
): Promise<{ dataUrl: string }> {
  const bytes = await getPreparedVisionBytes(store, source, prepare);
  return { dataUrl: `data:image/jpeg;base64,${bytes.toString("base64")}` };
}

async function getPreparedVisionBytes(
  store: BlobStore,
  source: { id: string; backendKey: string },
  prepare: (buf: Buffer) => Promise<Buffer>,
  original?: Buffer,
): Promise<Buffer> {
  const [cached] = await db
    .select({ backendKey: blobs.backendKey })
    .from(blobDerivatives)
    .innerJoin(blobs, eq(blobDerivatives.blobId, blobs.id))
    .where(
      and(
        eq(blobDerivatives.sourceBlobId, source.id),
        eq(blobDerivatives.purpose, VISION_PREP_PURPOSE),
      ),
    )
    .limit(1);

  let backendKey = cached?.backendKey;
  if (backendKey === undefined) {
    const sourceBytes =
      original ?? (await readBlobBytes(store, source.backendKey));
    const prepared = await prepare(sourceBytes);
    const { id: derivativeBlobId, backendKey: key } = await store.put(
      prepared,
      "image/jpeg",
    );
    // Two workers prepping the same source derive identical bytes (same
    // content-addressed row); the mapping insert loses nothing to the
    // primary-key conflict.
    await db
      .insert(blobDerivatives)
      .values({
        sourceBlobId: source.id,
        purpose: VISION_PREP_PURPOSE,
        blobId: derivativeBlobId,
      })
      .onConflictDoNothing();
    backendKey = key;
  }

  return readBlobBytes(store, backendKey);
}

/**
 * sharp prep (issue step 2): auto-rotate by EXIF, downscale the long edge
 * to 1600px, flatten transparency to white, re-encode JPEG q85. Vision
 * models do not need originals — this cuts tokens/cost significantly.
 * autoOrient is disabled at decode so the explicit .rotate() is the single,
 * deterministic orientation step (no double rotation).
 */
export async function prepareVisionImage(src: Buffer): Promise<Buffer> {
  try {
    return await sharp(src, { failOn: "none", autoOrient: false })
      .rotate()
      .resize({
        width: VISION_PREP_LONG_EDGE,
        height: VISION_PREP_LONG_EDGE,
        fit: "inside",
        withoutEnlargement: true,
      })
      .flatten({ background: "#ffffff" })
      .jpeg({ quality: VISION_PREP_QUALITY })
      .toBuffer();
  } catch {
    throw new PermanentError(
      "one of the uploaded photos could not be read as an image",
      { key: IMPORT_ERROR_KEYS.photoUnreadable },
    );
  }
}

async function readBlobBytes(
  store: BlobStore,
  backendKey: string,
): Promise<Buffer> {
  const stream = await store.get(backendKey);
  if (stream === null) {
    throw new PermanentError("the uploaded photo is no longer in storage", {
      key: IMPORT_ERROR_KEYS.photoMissing,
    });
  }
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

async function draftFromPhotos(
  job: typeof importJobs.$inferSelect,
  dataUrls: Array<{ dataUrl: string }>,
  provider: AiProvider | undefined,
): Promise<{ draft: RecipeDraft; photoRegions: PhotoRegion[] }> {
  try {
    const output = await callStructured({
      task: "vision",
      schema: visionOutputSchema,
      system: visionSystemPrompt(),
      user: visionUserText(dataUrls.length),
      images: dataUrls,
      userId: job.createdByUserId,
      jobId: job.id,
      provider,
    });
    const { photoRegions, ...draftOutput } = output;
    const draft = sanitiseRecipeDraft(draftOutput);
    if (draft === null) throw noRecipe();
    return { draft, photoRegions };
  } catch (err) {
    // The gateway made the one permitted repair call before it returned this
    // validation failure. Do not send another model request here.
    if (err instanceof AppError && err.appCode === "VALIDATION") {
      throw noRecipe();
    }
    throw err;
  }
}

async function resolvePageImages(
  store: BlobStore,
  pages: PreparedVisionPage[],
  modelRegions: PhotoRegion[],
): Promise<string[]> {
  const imageBlobIds: string[] = [];
  for (const [pageIndex, page] of pages.entries()) {
    const pageNumber = pageIndex + 1;
    const cached = await loadCachedPageCrops(page.source.id, pageNumber);
    if (cached.length > 0) {
      imageBlobIds.push(...cached.map((crop) => crop.blobId));
      continue;
    }

    const pageStats = await inspectPreparedPage(page.prepared);
    const regions = modelRegions
      .filter((region) => region.page === pageNumber)
      .sort(comparePhotoRegions);
    const usable: PhotoRegion[] = [];
    for (const region of regions) {
      if (await isUsablePhotoRegion(page.prepared, region, pageStats)) {
        usable.push(region);
      }
    }

    // An invalid/empty model result is not allowed to produce an empty gallery
    // when deterministic CV can still find a likely dish photograph.
    if (usable.length === 0) {
      const cvRegion = await findCvPhotoRegion(page.prepared, pageNumber);
      if (
        cvRegion !== null &&
        (await isUsablePhotoRegion(page.prepared, cvRegion, pageStats))
      ) {
        usable.push(cvRegion);
      }
    }

    if (usable.length === 0) {
      // Text-only and handwritten pages retain their original source blob.
      imageBlobIds.push(page.source.id);
      continue;
    }

    for (const [regionIndex, region] of usable.entries()) {
      imageBlobIds.push(
        await getOrCreatePageCrop(store, page, region, pageNumber, regionIndex),
      );
    }
  }
  return imageBlobIds;
}

function comparePhotoRegions(left: PhotoRegion, right: PhotoRegion): number {
  return left.y - right.y || left.x - right.x;
}

async function loadCachedPageCrops(
  sourceBlobId: string,
  pageNumber: number,
): Promise<Array<{ blobId: string; variant: string }>> {
  return db
    .select({
      blobId: blobDerivatives.blobId,
      variant: blobDerivatives.variant,
    })
    .from(blobDerivatives)
    .innerJoin(blobs, eq(blobDerivatives.blobId, blobs.id))
    .where(
      and(
        eq(blobDerivatives.sourceBlobId, sourceBlobId),
        eq(blobDerivatives.purpose, PAGE_CROP_PURPOSE),
        like(blobDerivatives.variant, `page-${pageNumber}-region-%`),
      ),
    )
    .orderBy(asc(blobDerivatives.variant));
}

async function getOrCreatePageCrop(
  store: BlobStore,
  page: PreparedVisionPage,
  region: PhotoRegion,
  pageNumber: number,
  regionIndex: number,
): Promise<string> {
  const variant = pageCropVariant(pageNumber, regionIndex);
  const [cached] = await db
    .select({ blobId: blobDerivatives.blobId })
    .from(blobDerivatives)
    .where(
      and(
        eq(blobDerivatives.sourceBlobId, page.source.id),
        eq(blobDerivatives.purpose, PAGE_CROP_PURPOSE),
        eq(blobDerivatives.variant, variant),
      ),
    )
    .limit(1);
  if (cached !== undefined) {
    await ensureThumbnail(cached.blobId);
    return cached.blobId;
  }

  const cropped = await cropOriginalImage(page.original, region);
  const stored = await store.put(cropped, "image/jpeg");
  return db.transaction(async (tx) => {
    await tx
      .insert(blobDerivatives)
      .values({
        sourceBlobId: page.source.id,
        purpose: PAGE_CROP_PURPOSE,
        variant,
        blobId: stored.id,
      })
      .onConflictDoNothing();
    const [mapping] = await tx
      .select({ blobId: blobDerivatives.blobId })
      .from(blobDerivatives)
      .where(
        and(
          eq(blobDerivatives.sourceBlobId, page.source.id),
          eq(blobDerivatives.purpose, PAGE_CROP_PURPOSE),
          eq(blobDerivatives.variant, variant),
        ),
      )
      .limit(1);
    if (mapping === undefined) {
      throw new Error("vision: page crop mapping insert returned no row");
    }
    await enqueueThumbnailIfNeeded(tx, mapping.blobId);
    return mapping.blobId;
  });
}

async function ensureThumbnail(blobId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await enqueueThumbnailIfNeeded(tx, blobId);
  });
}

async function enqueueThumbnailIfNeeded(
  tx: DbTx,
  blobId: string,
): Promise<void> {
  const [blob] = await tx
    .select({ mime: blobs.mime, thumbKey: blobs.thumbKey })
    .from(blobs)
    .where(eq(blobs.id, blobId))
    .limit(1);
  if (blob !== undefined && needsThumbnail(blob.mime, blob.thumbKey)) {
    await thumbnailTask.enqueue(
      tx,
      { blobId },
      { jobKey: thumbnailJobKey(blobId) },
    );
  }
}

async function persistVisionDraft(
  job: typeof importJobs.$inferSelect,
  sourceBlobs: Array<{ id: string; sha256: string }>,
  draft: RecipeDraft,
  imageBlobIds: string[],
): Promise<void> {
  await db.transaction(async (tx) => {
    const [source] = await tx
      .insert(sources)
      .values({
        kind: "image",
        importJobId: job.id,
        blobId: sourceBlobs[0]!.id,
        // Provenance: the original photo's content hash (the web fetch step
        // stores the HTML hash in the same column for the same reason).
        contentSha256: sourceBlobs[0]!.sha256,
      })
      .returning({ id: sources.id });
    if (source === undefined) {
      throw new Error("vision: sources insert returned no row");
    }

    await persistDraft({
      tx,
      job,
      source,
      draft,
      // Photo crops (or original source pages when no crop is usable) become
      // the recipe's gallery in page order. The original first page remains
      // the source/provenance blob above, even when its crop is attached.
      imageBlobIds,
      nextStep: job.translate ? "translate" : "parse_ingredients",
    });
  });
}

function noRecipe(): PermanentError {
  return new PermanentError(
    "the photo(s) did not contain a recognisable recipe",
    {
      key: IMPORT_ERROR_KEYS.photoNoRecipe,
    },
  );
}
