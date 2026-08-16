/**
 * imports.vision_extract (breadcrumb-2dn.9, T6 "fetch (image)"): turn the
 * user's photo(s) into the first durable recipe draft — the vision-model
 * analogue of imports.structure. NO OCR fallback ships: a bad transcription
 * silently poisons the crux layer, so without a configured vision model the
 * job fails fast with a user-readable message (and the capture screen never
 * offers the photo lane).
 *
 * One model call per import: the prepared image(s) ride the user message as
 * content parts, the response is schema-constrained to RecipeDraft (the SAME
 * Zod schema the structure step uses), and the draft is persisted through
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
 * tokens + estimated cost in ai_usage for every wire call (task "vision").
 */

import { and, asc, eq } from "drizzle-orm";
import sharp from "sharp";

import { visionSystemPrompt, visionUserText } from "../../ai/prompts/vision.js";
import { callStructured } from "../../ai/structured.js";
import type { AiProvider } from "../../ai/provider.js";
import { config } from "../../config.js";
import { db } from "../../db/client.js";
import {
  blobDerivatives,
  blobs,
  importJobBlobs,
  importJobs,
  sources,
} from "../../db/schema/index.js";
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
import { persistDraft } from "./persist-draft.js";

/** Derivative purpose tag for the vision-prepared image (see blobDerivatives). */
export const VISION_PREP_PURPOSE = "vision-prep";
/** Long edge of the prepared image (issue step 2). */
export const VISION_PREP_LONG_EDGE = 1600;
/** JPEG quality of the prepared image (issue step 2). */
export const VISION_PREP_QUALITY = 85;
/** At most this many images go into ONE vision model call (issue step 4). */
export const VISION_MAX_IMAGES = 4;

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
  const dataUrls = await Promise.all(
    sourceBlobs.map((blob) =>
      prepareVisionDataUrl(store, blob, opts.prepare ?? prepareVisionImage),
    ),
  );

  const draft = await draftFromPhotos(job, dataUrls, opts.provider);
  await persistVisionDraft(job, sourceBlobs, draft);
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

/** Returns the prepared image's bytes as a base64 data URL, deriving it
 * once (blob_derivatives cache) and reusing it on retries. Exported for
 * the derivative-cache acceptance test. */
export async function prepareVisionDataUrl(
  store: BlobStore,
  source: { id: string; backendKey: string },
  prepare: (buf: Buffer) => Promise<Buffer>,
): Promise<{ dataUrl: string }> {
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
    const original = await readBlobBytes(store, source.backendKey);
    const prepared = await prepare(original);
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

  const bytes = await readBlobBytes(store, backendKey);
  return { dataUrl: `data:image/jpeg;base64,${bytes.toString("base64")}` };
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
): Promise<RecipeDraft> {
  try {
    const draft = await callStructured({
      task: "vision",
      schema: recipeDraftSchema,
      system: visionSystemPrompt(),
      user: visionUserText(dataUrls.length),
      images: dataUrls,
      userId: job.createdByUserId,
      jobId: job.id,
      provider,
    });
    const sane = sanitiseRecipeDraft(draft);
    if (sane === null) throw noRecipe();
    return sane;
  } catch (err) {
    // The gateway made the one permitted repair call before it returned this
    // validation failure. Do not send another model request here.
    if (err instanceof AppError && err.appCode === "VALIDATION") {
      throw noRecipe();
    }
    throw err;
  }
}

async function persistVisionDraft(
  job: typeof importJobs.$inferSelect,
  sourceBlobs: Array<{ id: string; sha256: string }>,
  draft: RecipeDraft,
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
      // The user's own photos become the recipe's gallery, in page order —
      // the same contract the structure step applies to downloaded images.
      imageBlobIds: sourceBlobs.map((blob) => blob.id),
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
