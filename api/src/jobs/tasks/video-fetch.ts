import { createReadStream } from "node:fs";

import { asc, eq } from "drizzle-orm";
import { db } from "../../db/client.js";
import {
  blobDerivatives,
  importJobs,
  sourceImages,
  sources,
} from "../../db/schema/index.js";
import {
  audioFileStream,
  videoFileStream,
  withDownloadedInstagramVideo,
  withDownloadedYoutubeVideo,
  type ConsumeVideoDownload,
  type DownloadedVideo,
  type VideoPlatform,
} from "../../domain/import/instagram-video.js";
import { videoReaderText } from "../../domain/import/video-text.js";
import { chain } from "../../domain/jobs/state.js";
import { fileTypeFromPath } from "../../file-type.js";
import { isInstagramMediaUrl } from "../../domain/import/instagram.js";
import { youtubeVideoUrl } from "../../domain/import/youtube.js";
import { logger } from "../../logger.js";
import type { BlobStore } from "../../storage/blob-store.js";
import { blobStore as defaultBlobStore } from "../../storage/index.js";
import { defineTask } from "../index.js";
import { PermanentError, runImportStep } from "../retry.js";
import { importJobPayloadSchema, loadImportJob } from "./imports.js";
import { needsThumbnail, thumbnailJobKey, thumbnailTask } from "./thumbnail.js";

export const VIDEO_TRANSCRIPTION_AUDIO_PURPOSE = "video-transcription-audio";

export const videoFetchTask = defineTask({
  name: "imports.video_fetch",
  schema: importJobPayloadSchema,
  run: async ({ payload, helpers }) => {
    await runImportStep({
      jobId: payload.importJobId,
      helpers,
      run: () => videoFetchImport(payload.importJobId),
    });
  },
});

/** Exported for focused tests; production enters through the registered task. */
export async function videoFetchImport(
  jobId: string,
  opts: {
    store?: BlobStore;
    downloader?: <T>(
      url: string,
      consume: ConsumeVideoDownload<T>,
    ) => Promise<T>;
  } = {},
): Promise<void> {
  const job = await loadImportJob(jobId);
  if (job.inputKind !== "video" || job.inputRef === null) {
    throw new PermanentError("video fetch requires a supported video URL job");
  }

  // The source + next enqueue commit together below. This guard makes a
  // manually duplicated queue delivery idempotent without another download.
  const [existing] = await db
    .select({ id: sources.id })
    .from(sources)
    .where(eq(sources.importJobId, job.id))
    .orderBy(asc(sources.capturedAt))
    .limit(1);
  if (existing !== undefined) {
    await db.transaction(async (tx) => {
      await chain(tx, job.id, "transcribe", { importJobId: job.id });
    });
    return;
  }

  const store = opts.store ?? (await defaultBlobStore);
  const downloader =
    opts.downloader ??
    (async <T>(url: string, consume: ConsumeVideoDownload<T>) => {
      const platform = videoPlatformForUrl(url);
      if (platform === null) {
        throw new PermanentError("this is not a supported video URL");
      }
      return platform === "instagram"
        ? withDownloadedInstagramVideo(url, consume)
        : withDownloadedYoutubeVideo(url, consume);
    });
  await downloader(job.inputRef, async (download) => {
    await persistDownloadedVideo(store, job, download);
  });
}

function videoPlatformForUrl(url: string): VideoPlatform | null {
  if (isInstagramMediaUrl(url)) return "instagram";
  if (youtubeVideoUrl(url) !== null) return "youtube";
  return null;
}

async function persistDownloadedVideo(
  store: BlobStore,
  job: Awaited<ReturnType<typeof loadImportJob>>,
  download: DownloadedVideo,
): Promise<void> {
  // Blob I/O stays outside the transaction. The rows are content-addressed;
  // if persistence rolls back, a retry reuses rather than duplicates bytes.
  // Legacy downloader seams omitted platform; infer it from the captured URL
  // so their metadata still persists correctly.
  const platform =
    download.metadata.platform ??
    videoPlatformForUrl(job.inputRef ?? "") ??
    "instagram";
  const video = await store.put(videoFileStream(download), "video/mp4");
  const audioStream = audioFileStream(download);
  const audio =
    audioStream === null ? null : await store.put(audioStream, "audio/mpeg");

  let thumbnail: Awaited<ReturnType<BlobStore["put"]>> | null = null;
  if (download.thumbnailPath !== null) {
    try {
      const detected = await fileTypeFromPath(download.thumbnailPath);
      if (detected?.mime.startsWith("image/")) {
        thumbnail = await store.put(
          createReadStream(download.thumbnailPath),
          detected.mime,
          {
            afterRow: async (tx, blob) => {
              if (!needsThumbnail(blob.mime, blob.thumbKey)) return;
              await thumbnailTask.enqueue(
                tx,
                { blobId: blob.id },
                { jobKey: thumbnailJobKey(blob.id) },
              );
            },
          },
        );
      }
    } catch (err) {
      // A poster is presentation, not recipe evidence. Keep the downloaded
      // video/caption/audio useful when a platform's thumbnail is malformed.
      logger.warn({ err, jobId: job.id }, "video poster skipped");
    }
  }

  const metadata = {
    platform,
    id: download.metadata.id,
    title: download.metadata.title,
    caption: download.metadata.caption,
    durationSeconds: download.metadata.durationSeconds,
    uploader: download.metadata.uploader,
    uploaderId: download.metadata.uploaderId,
    channel: download.metadata.channel,
    hasAudio: download.metadata.hasAudio,
  };

  await db.transaction(async (tx) => {
    const [source] = await tx
      .insert(sources)
      .values({
        kind: "video",
        importJobId: job.id,
        url: download.metadata.webpageUrl,
        blobId: video.id,
        readerText: videoReaderText(download.metadata.caption, null, platform),
        structuredData: metadata,
        contentSha256: video.sha256,
      })
      .returning({ id: sources.id });
    if (source === undefined) {
      throw new Error("video fetch: sources insert returned no row");
    }
    if (audio !== null) {
      await tx
        .insert(blobDerivatives)
        .values({
          sourceBlobId: video.id,
          purpose: VIDEO_TRANSCRIPTION_AUDIO_PURPOSE,
          blobId: audio.id,
        })
        .onConflictDoNothing();
    }
    if (thumbnail !== null) {
      await tx.insert(sourceImages).values({
        sourceId: source.id,
        blobId: thumbnail.id,
        url: null,
        position: 0,
      });
    }
    await tx
      .update(importJobs)
      .set({ blobId: video.id })
      .where(eq(importJobs.id, job.id));
    await chain(tx, job.id, "transcribe", { importJobId: job.id });
  });
}
