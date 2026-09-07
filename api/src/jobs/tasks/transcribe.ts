import { and, asc, eq } from "drizzle-orm";

import {
  transcribeAudio,
  type TranscriptionProvider,
} from "../../ai/transcription.js";
import { config } from "../../config.js";
import { db } from "../../db/client.js";
import { blobDerivatives, blobs, sources } from "../../db/schema/index.js";
import { MAX_VIDEO_AUDIO_BYTES } from "../../domain/import/instagram-video.js";
import {
  parseVideoSourceMetadata,
  videoReaderText,
} from "../../domain/import/video-text.js";
import { chain } from "../../domain/jobs/state.js";
import type { BlobStore } from "../../storage/blob-store.js";
import { blobStore as defaultBlobStore } from "../../storage/index.js";
import { defineTask } from "../index.js";
import { IMPORT_ERROR_KEYS, PermanentError, runImportStep } from "../retry.js";
import { importJobPayloadSchema, loadImportJob } from "./imports.js";
import { VIDEO_TRANSCRIPTION_AUDIO_PURPOSE } from "./video-fetch.js";

const TRANSCRIPTION_PROMPT =
  "Cooking recipe narration. Preserve spoken quantities, units, temperatures, ingredient names, and times exactly. Keep the spoken language.";

export const transcribeTask = defineTask({
  name: "imports.transcribe",
  schema: importJobPayloadSchema,
  run: async ({ payload, helpers }) => {
    await runImportStep({
      jobId: payload.importJobId,
      helpers,
      run: () => transcribeVideoImport(payload.importJobId),
    });
  },
});

/** Exported for focused database-backed tests. */
export async function transcribeVideoImport(
  jobId: string,
  opts: {
    store?: BlobStore;
    provider?: TranscriptionProvider;
  } = {},
): Promise<void> {
  const job = await loadImportJob(jobId);
  const [source] = await db
    .select()
    .from(sources)
    .where(eq(sources.importJobId, job.id))
    .orderBy(asc(sources.capturedAt))
    .limit(1);
  if (
    source === undefined ||
    source.kind !== "video" ||
    source.blobId === null
  ) {
    throw new PermanentError("video transcription source is missing");
  }

  const metadata = parseVideoSourceMetadata(source.structuredData);
  if (metadata === null) {
    throw new PermanentError("video transcription metadata is missing");
  }

  let transcript: string | null = null;
  if (metadata.hasAudio) {
    requireTranscriptionConfig();
    const [audio] = await db
      .select({ backendKey: blobs.backendKey })
      .from(blobDerivatives)
      .innerJoin(blobs, eq(blobDerivatives.blobId, blobs.id))
      .where(
        and(
          eq(blobDerivatives.sourceBlobId, source.blobId),
          eq(blobDerivatives.purpose, VIDEO_TRANSCRIPTION_AUDIO_PURPOSE),
        ),
      )
      .limit(1);
    if (audio === undefined) {
      throw new PermanentError("video transcription audio is missing");
    }
    const store = opts.store ?? (await defaultBlobStore);
    const audioBytes = await readAudio(store, audio.backendKey);
    transcript = await transcribeAudio({
      audio: audioBytes,
      prompt: TRANSCRIPTION_PROMPT,
      userId: job.createdByUserId,
      jobId: job.id,
      provider: opts.provider,
    });
  }

  const readerText = videoReaderText(
    metadata.caption,
    transcript,
    metadata.platform,
  );
  if (readerText === null) {
    throw new PermanentError(
      "the video description/caption and audio contain no recognisable recipe text",
      { key: IMPORT_ERROR_KEYS.pageNoRecipe },
    );
  }

  await db.transaction(async (tx) => {
    await tx
      .update(sources)
      .set({ readerText })
      .where(eq(sources.id, source.id));
    await chain(tx, job.id, "structure", { importJobId: job.id });
  });
}

export function requireTranscriptionConfig(): void {
  if (
    config.MODEL_TRANSCRIPTION === undefined ||
    config.TRANSCRIPTION_BASE_URL === undefined
  ) {
    throw new PermanentError(
      "Video import needs a transcription model. Ask your instance admin to configure MODEL_TRANSCRIPTION and TRANSCRIPTION_BASE_URL.",
      { key: IMPORT_ERROR_KEYS.transcriptionModelNotConfigured },
    );
  }
}

async function readAudio(
  store: BlobStore,
  backendKey: string,
): Promise<Buffer> {
  const stream = await store.get(backendKey);
  if (stream === null) {
    throw new PermanentError("video transcription audio is no longer stored");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > MAX_VIDEO_AUDIO_BYTES) {
      throw new PermanentError("video transcription audio is too large", {
        key: IMPORT_ERROR_KEYS.videoTooLong,
        params: { maxMinutes: 30 },
      });
    }
    chunks.push(bytes);
  }
  return Buffer.concat(chunks, size);
}
