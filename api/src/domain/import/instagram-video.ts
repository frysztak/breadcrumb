import { spawn } from "node:child_process";
import { constants, createReadStream } from "node:fs";
import {
  access,
  chmod,
  copyFile,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { z } from "zod";
import { YtDlp, type ArgsOptions } from "ytdlp-nodejs";

import { config } from "../../config.js";
import { fileTypeFromPath } from "../../file-type.js";
import {
  IMPORT_ERROR_KEYS,
  PermanentError,
  TransientError,
} from "../../jobs/retry.js";
import { instagramMediaUrl } from "./instagram.js";
import { youtubeVideoUrl } from "./youtube.js";

export const MAX_VIDEO_BYTES = 250 * 1024 * 1024;
export const MAX_VIDEO_AUDIO_BYTES = 24 * 1024 * 1024;
export const MAX_VIDEO_DURATION_SECONDS = 30 * 60;
export const VIDEO_DOWNLOAD_TIMEOUT_MS = 3 * 60_000;
// Keep the Instagram names as aliases for existing callers and persisted-job
// tests; the limits apply equally to every URL handled by this pipeline.
export const MAX_INSTAGRAM_VIDEO_BYTES = MAX_VIDEO_BYTES;
export const MAX_INSTAGRAM_AUDIO_BYTES = MAX_VIDEO_AUDIO_BYTES;
export const MAX_INSTAGRAM_DURATION_SECONDS = MAX_VIDEO_DURATION_SECONDS;
export const INSTAGRAM_DOWNLOAD_TIMEOUT_MS = VIDEO_DOWNLOAD_TIMEOUT_MS;
const MEDIA_TOOL_TIMEOUT_MS = 2 * 60_000;

const infoSchema = z.object({
  id: z.string().min(1),
  title: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  duration: z.number().nonnegative().nullable().optional(),
  webpage_url: z.string().url().nullable().optional(),
  original_url: z.string().url().nullable().optional(),
  uploader: z.string().nullable().optional(),
  uploader_id: z.string().nullable().optional(),
  channel: z.string().nullable().optional(),
});

export type VideoPlatform = "instagram" | "youtube";

export interface VideoMetadata {
  /** Custom downloader seams may omit it; the built-in downloader sets it. */
  platform?: VideoPlatform;
  id: string;
  title: string | null;
  caption: string | null;
  durationSeconds: number | null;
  webpageUrl: string;
  uploader: string | null;
  uploaderId: string | null;
  channel: string | null;
  hasAudio: boolean;
}

export type InstagramVideoMetadata = VideoMetadata;
export type DownloadedVideo = {
  videoPath: string;
  audioPath: string | null;
  thumbnailPath: string | null;
  metadata: VideoMetadata;
};
export type DownloadedInstagramVideo = DownloadedVideo;
export type ConsumeVideoDownload<T> = (download: DownloadedVideo) => Promise<T>;
export type ConsumeInstagramDownload<T> = ConsumeVideoDownload<T>;

/** Options are exported so the safety perimeter is unit-testable. */
export function videoDownloadOptions(
  workDir: string,
  cookieFile?: string,
): ArgsOptions {
  return {
    ignoreConfig: true,
    noCacheDir: true,
    noPlaylist: true,
    playlistItems: "1",
    // Do not add --max-downloads=1: yt-dlp exits 101 after the first successful
    // item, which wrappers correctly interpret as failure. noPlaylist plus
    // playlistItems=1 provides the same one-item boundary with exit 0.
    abortOnError: true,
    socketTimeout: 20,
    retries: 3,
    fragmentRetries: 3,
    maxFilesize: "250M",
    matchFilter: `!is_live & duration <=? ${MAX_VIDEO_DURATION_SECONDS}`,
    // Prefer the best video plus a separate audio stream when the platform
    // exposes one; fall back to its combined/direct format (or video-only for
    // genuinely silent posts). ffmpeg merges without re-encoding.
    format: "bestvideo*+bestaudio/best",
    mergeOutputFormat: "mp4",
    remuxVideo: "mp4",
    writeInfoJson: true,
    cleanInfoJson: true,
    writeThumbnail: true,
    convertThumbnails: "jpg",
    forceOverwrites: true,
    noPart: true,
    noMtime: true,
    paths: { home: workDir, temp: workDir },
    ...(cookieFile === undefined ? {} : { cookies: cookieFile }),
  };
}

/** Backwards-compatible name for the Instagram branch's yt-dlp options. */
export function instagramDownloadOptions(
  workDir: string,
  cookieFile?: string,
): ArgsOptions {
  return videoDownloadOptions(workDir, cookieFile);
}

/** The YouTube branch uses the same bounded yt-dlp options without cookies. */
export function youtubeDownloadOptions(workDir: string): ArgsOptions {
  return videoDownloadOptions(workDir);
}

/**
 * Downloads one social video item, extracts a compact mono MP3, and exposes
 * the temporary files only for the duration of `consume`. The callback must
 * persist anything it needs; the directory is removed in `finally` on success,
 * failure, and timeout.
 */
export async function withDownloadedInstagramVideo<T>(
  rawUrl: string,
  consume: ConsumeInstagramDownload<T>,
): Promise<T> {
  return withDownloadedVideo(rawUrl, "instagram", consume);
}

export async function withDownloadedYoutubeVideo<T>(
  rawUrl: string,
  consume: ConsumeVideoDownload<T>,
): Promise<T> {
  return withDownloadedVideo(rawUrl, "youtube", consume);
}

/** Shared yt-dlp/ffmpeg implementation for recognised social-video URLs. */
export async function withDownloadedVideo<T>(
  rawUrl: string,
  platform: VideoPlatform,
  consume: ConsumeVideoDownload<T>,
): Promise<T> {
  const canonicalUrl = canonicalVideoUrl(rawUrl, platform);
  const label = videoPlatformLabel(platform);
  if (canonicalUrl === null) {
    throw new PermanentError(unsupportedVideoMessage(platform), {
      key: noVideoErrorKey(platform),
    });
  }

  const workDir = await mkdtemp(path.join(tmpdir(), `breadcrumb-${platform}-`));
  try {
    const [ytDlpPath, ffmpegPath, ffprobePath, cookieFile] = await Promise.all([
      resolveExecutable(config.YT_DLP_PATH),
      resolveExecutable(config.FFMPEG_PATH),
      resolveExecutable(config.FFPROBE_PATH),
      platform === "instagram"
        ? copyInstagramCookieSecret(workDir, config.INSTAGRAM_COOKIES_FILE)
        : undefined,
    ]);
    const ytdlp = new YtDlp({
      binaryPath: ytDlpPath,
      ffmpegPath,
    });
    const command = ytdlp
      .download(canonicalUrl)
      .setOutputTemplate(path.join(workDir, "source.%(ext)s"))
      .options(videoDownloadOptions(workDir, cookieFile));

    let stderr = "";
    let timedOut = false;
    let tooLarge = false;
    command.on("stderr", (chunk) => {
      stderr = appendBounded(stderr, chunk, 32_000);
    });
    command.on("progress", (progress) => {
      if (
        (progress.downloaded ?? 0) > MAX_VIDEO_BYTES ||
        (progress.total ?? 0) > MAX_VIDEO_BYTES
      ) {
        tooLarge = true;
        command.kill("SIGKILL");
      }
    });
    const timeout = setTimeout(() => {
      timedOut = true;
      command.kill("SIGKILL");
    }, VIDEO_DOWNLOAD_TIMEOUT_MS);

    try {
      await command.run();
    } catch (err) {
      if (tooLarge) {
        throw new PermanentError(`the ${label} video is too large`, {
          key: IMPORT_ERROR_KEYS.videoTooLarge,
          params: { maxMb: MAX_VIDEO_BYTES / 1024 / 1024 },
        });
      }
      if (timedOut) {
        throw new TransientError(
          `${label} download timed out after ${VIDEO_DOWNLOAD_TIMEOUT_MS}ms`,
        );
      }
      throw mapYtDlpError(err, stderr, platform);
    } finally {
      clearTimeout(timeout);
    }

    const files = await readdir(workDir);
    const videoPath = path.join(workDir, "source.mp4");
    if (!files.includes("source.mp4")) {
      throw new PermanentError(
        `${label} did not provide a downloadable video`,
        {
          key: noVideoErrorKey(platform),
        },
      );
    }
    await validateVideoFile(videoPath, platform);

    const rawInfo = await readInfoFile(workDir, files, platform);
    const probedDuration = await probeDuration(ffprobePath, videoPath);
    const durationSeconds = probedDuration ?? rawInfo.duration ?? null;
    if (
      durationSeconds !== null &&
      durationSeconds > MAX_VIDEO_DURATION_SECONDS
    ) {
      throw new PermanentError(
        `video is longer than ${MAX_VIDEO_DURATION_SECONDS} seconds`,
        {
          key: IMPORT_ERROR_KEYS.videoTooLong,
          params: { maxMinutes: MAX_VIDEO_DURATION_SECONDS / 60 },
        },
      );
    }

    const audioPath = await extractAudio(ffmpegPath, videoPath, workDir);
    const thumbnailPath = await findThumbnail(workDir, files);
    // Await the consumer before finally removes workDir. Returning the promise
    // directly would let cleanup race blob-store reads from these paths.
    return await consume({
      videoPath,
      audioPath,
      thumbnailPath,
      metadata: {
        platform,
        id: rawInfo.id,
        title: rawInfo.title ?? null,
        caption: cleanText(rawInfo.description),
        durationSeconds,
        webpageUrl: rawInfo.webpage_url ?? rawInfo.original_url ?? canonicalUrl,
        uploader: rawInfo.uploader ?? null,
        uploaderId: rawInfo.uploader_id ?? null,
        channel: rawInfo.channel ?? null,
        hasAudio: audioPath !== null,
      },
    });
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

function canonicalVideoUrl(
  rawUrl: string,
  platform: VideoPlatform,
): string | null {
  if (platform === "instagram")
    return instagramMediaUrl(rawUrl)?.canonicalUrl ?? null;
  return youtubeVideoUrl(rawUrl)?.canonicalUrl ?? null;
}

function videoPlatformLabel(platform: VideoPlatform): string {
  return platform === "instagram" ? "Instagram" : "YouTube";
}

function unsupportedVideoMessage(platform: VideoPlatform): string {
  return platform === "instagram"
    ? "this is not a supported Instagram media URL"
    : "this is not a supported YouTube video URL";
}

function noVideoErrorKey(platform: VideoPlatform): string {
  return platform === "instagram"
    ? IMPORT_ERROR_KEYS.instagramNoVideo
    : IMPORT_ERROR_KEYS.youtubeNoVideo;
}

async function readInfoFile(
  workDir: string,
  files: string[],
  platform: VideoPlatform,
): Promise<z.infer<typeof infoSchema>> {
  const filename = files.find((name) => name.endsWith(".info.json"));
  if (filename === undefined) {
    throw new TransientError("yt-dlp completed without an info JSON file");
  }
  let json: unknown;
  try {
    json = JSON.parse(await readFile(path.join(workDir, filename), "utf8"));
  } catch (err) {
    throw new TransientError(
      `could not read yt-dlp metadata: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const parsed = infoSchema.safeParse(json);
  if (!parsed.success) {
    throw new TransientError(
      `yt-dlp returned malformed ${videoPlatformLabel(platform)} metadata`,
    );
  }
  return parsed.data;
}

async function validateVideoFile(
  videoPath: string,
  platform: VideoPlatform,
): Promise<void> {
  const [metadata, detected] = await Promise.all([
    stat(videoPath),
    fileTypeFromPath(videoPath),
  ]);
  if (metadata.size > MAX_VIDEO_BYTES) {
    throw new PermanentError(`video exceeds ${MAX_VIDEO_BYTES} bytes`, {
      key: IMPORT_ERROR_KEYS.videoTooLarge,
      params: { maxMb: MAX_VIDEO_BYTES / 1024 / 1024 },
    });
  }
  if (detected?.mime !== "video/mp4") {
    throw new PermanentError(
      `${videoPlatformLabel(platform)} returned an unreadable video`,
      { key: noVideoErrorKey(platform) },
    );
  }
}

async function findThumbnail(
  workDir: string,
  files: string[],
): Promise<string | null> {
  for (const filename of files) {
    if (!/^source\.(?:jpe?g|png|webp)$/i.test(filename)) continue;
    const candidate = path.join(workDir, filename);
    const detected = await fileTypeFromPath(candidate);
    if (detected?.mime.startsWith("image/")) return candidate;
  }
  return null;
}

async function extractAudio(
  ffmpegPath: string,
  videoPath: string,
  workDir: string,
): Promise<string | null> {
  const audioPath = path.join(workDir, "source-audio.mp3");
  const result = await runProcess(
    ffmpegPath,
    [
      "-nostdin",
      "-hide_banner",
      "-loglevel",
      "error",
      "-i",
      videoPath,
      "-map",
      "0:a:0?",
      "-vn",
      "-ac",
      "1",
      "-ar",
      "16000",
      "-b:a",
      "64k",
      "-f",
      "mp3",
      audioPath,
    ],
    MEDIA_TOOL_TIMEOUT_MS,
  );
  if (result.timedOut) {
    throw new TransientError("audio extraction timed out");
  }
  if (result.code !== 0) {
    if (
      /does not contain any stream|matches no streams|output file.*no stream/i.test(
        result.stderr,
      )
    ) {
      return null;
    }
    throw new PermanentError("the downloaded video audio could not be read");
  }
  try {
    const metadata = await stat(audioPath);
    if (metadata.size === 0) return null;
    if (metadata.size > MAX_VIDEO_AUDIO_BYTES) {
      throw new PermanentError(
        `transcription audio exceeds ${MAX_VIDEO_AUDIO_BYTES} bytes`,
        {
          key: IMPORT_ERROR_KEYS.videoTooLong,
          params: { maxMinutes: MAX_VIDEO_DURATION_SECONDS / 60 },
        },
      );
    }
    return audioPath;
  } catch (err) {
    if (isNodeError(err, "ENOENT")) return null;
    throw err;
  }
}

async function probeDuration(
  ffprobePath: string,
  videoPath: string,
): Promise<number | null> {
  const result = await runProcess(
    ffprobePath,
    [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "default=noprint_wrappers=1:nokey=1",
      videoPath,
    ],
    MEDIA_TOOL_TIMEOUT_MS,
  );
  if (result.timedOut || result.code !== 0) return null;
  const duration = Number(result.stdout.trim());
  return Number.isFinite(duration) && duration >= 0 ? duration : null;
}

export async function copyInstagramCookieSecret(
  workDir: string,
  source: string | undefined,
): Promise<string | undefined> {
  if (source === undefined) return undefined;
  const destination = path.join(workDir, "instagram-cookies.txt");
  try {
    await access(source, constants.R_OK);
    await copyFile(source, destination);
    await chmod(destination, 0o600);
    return destination;
  } catch {
    throw new PermanentError(
      "the configured Instagram cookie file cannot be read",
      { key: IMPORT_ERROR_KEYS.instagramCookieUnreadable },
    );
  }
}

async function resolveExecutable(configured: string): Promise<string> {
  const candidates = configured.includes(path.sep)
    ? [configured]
    : (process.env.PATH ?? "")
        .split(path.delimiter)
        .filter(Boolean)
        .map((directory) => path.join(directory, configured));
  for (const candidate of candidates) {
    try {
      await access(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Try the next PATH entry.
    }
  }
  throw new PermanentError(
    `required video tool is not executable: ${configured}`,
    { key: IMPORT_ERROR_KEYS.videoToolsUnavailable },
  );
}

export function mapYtDlpError(
  err: unknown,
  stderr: string,
  platform: VideoPlatform = "instagram",
): Error {
  const detail = `${err instanceof Error ? err.message : String(err)}\n${stderr}`;
  const label = videoPlatformLabel(platform);
  if (
    /login|logged[- ]in|registered users|cookies?.*(?:invalid|no longer valid)|private (?:post|video)|members-only|sign in to confirm|confirm you(?:'|’)re not a bot|rate[- ]limit.*anonymously|HTTP Error (?:401|403)/i.test(
      detail,
    )
  ) {
    return new PermanentError(
      `${label} requires a valid logged-in cookie for this video`,
      { key: loginErrorKey(platform) },
    );
  }
  if (
    /there is no video|no video formats|unsupported URL|empty media response|video unavailable|HTTP Error 404/i.test(
      detail,
    )
  ) {
    return new PermanentError(
      platform === "instagram"
        ? "the Instagram post does not contain a video"
        : "YouTube did not provide a downloadable video",
      { key: noVideoErrorKey(platform) },
    );
  }
  if (/larger than max-filesize|maximum file size|exceeds.*250/i.test(detail)) {
    return new PermanentError(`the ${label} video is too large`, {
      key: IMPORT_ERROR_KEYS.videoTooLarge,
      params: { maxMb: MAX_VIDEO_BYTES / 1024 / 1024 },
    });
  }
  if (/does not pass filter.*duration|longer than/i.test(detail)) {
    return new PermanentError(`the ${label} video is too long`, {
      key: IMPORT_ERROR_KEYS.videoTooLong,
      params: { maxMinutes: MAX_VIDEO_DURATION_SECONDS / 60 },
    });
  }
  if (
    /HTTP Error 429|HTTP Error 5\d\d|timed? out|network|connection|temporary/i.test(
      detail,
    )
  ) {
    return new TransientError(`temporary problem downloading ${label} video`);
  }
  // Extractors change frequently. An unknown error is safer to retry than to
  // turn into a permanent user decision.
  return new TransientError(`${label} video download failed`);
}

function loginErrorKey(platform: VideoPlatform): string {
  return platform === "instagram"
    ? IMPORT_ERROR_KEYS.instagramLoginRequired
    : IMPORT_ERROR_KEYS.youtubeLoginRequired;
}

async function runProcess(
  command: string,
  args: string[],
  timeoutMs: number,
): Promise<{
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    child.stdout.on("data", (chunk) => {
      stdout = appendBounded(stdout, String(chunk), 32_000);
    });
    child.stderr.on("data", (chunk) => {
      stderr = appendBounded(stderr, String(chunk), 32_000);
    });
    child.once("error", reject);
    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.once("close", (code) => {
      clearTimeout(timeout);
      resolve({ code, stdout, stderr, timedOut });
    });
  });
}

function appendBounded(current: string, addition: string, max: number): string {
  const combined = current + addition;
  return combined.length <= max ? combined : combined.slice(-max);
}

function cleanText(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === "" ? null : trimmed;
}

function isNodeError(err: unknown, code: string): boolean {
  return (
    err instanceof Error &&
    "code" in err &&
    (err as NodeJS.ErrnoException).code === code
  );
}

/** Streams are exported only through the callback lifetime. */
export function videoFileStream(download: DownloadedInstagramVideo) {
  return createReadStream(download.videoPath);
}

export function audioFileStream(download: DownloadedInstagramVideo) {
  return download.audioPath === null
    ? null
    : createReadStream(download.audioPath);
}
