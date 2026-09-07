import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  copyInstagramCookieSecret,
  instagramDownloadOptions,
  mapYtDlpError,
  MAX_INSTAGRAM_DURATION_SECONDS,
  youtubeDownloadOptions,
} from "../../../src/domain/import/instagram-video.js";

describe("Instagram yt-dlp safety options", () => {
  it("downloads one bounded non-live item without ambient config", () => {
    const options = instagramDownloadOptions("/work");
    expect(options).toMatchObject({
      ignoreConfig: true,
      noCacheDir: true,
      noPlaylist: true,
      playlistItems: "1",
      abortOnError: true,
      maxFilesize: "250M",
      matchFilter: `!is_live & duration <=? ${MAX_INSTAGRAM_DURATION_SECONDS}`,
      format: "bestvideo*+bestaudio/best",
      mergeOutputFormat: "mp4",
      writeInfoJson: true,
      cleanInfoJson: true,
      writeThumbnail: true,
      convertThumbnails: "jpg",
      remuxVideo: "mp4",
      paths: { home: "/work", temp: "/work" },
    });
    expect(options.maxDownloads).toBeUndefined();
    expect(options.cookies).toBeUndefined();
  });

  it("passes only a per-job cookie copy path", () => {
    expect(
      instagramDownloadOptions("/work", "/work/instagram-cookies.txt").cookies,
    ).toBe("/work/instagram-cookies.txt");
  });

  it("uses the same bounded options for YouTube without Instagram cookies", () => {
    expect(youtubeDownloadOptions("/work")).toMatchObject({
      noPlaylist: true,
      playlistItems: "1",
      maxFilesize: "250M",
      matchFilter: `!is_live & duration <=? ${MAX_INSTAGRAM_DURATION_SECONDS}`,
      format: "bestvideo*+bestaudio/best",
      mergeOutputFormat: "mp4",
      writeInfoJson: true,
      writeThumbnail: true,
    });
    expect(youtubeDownloadOptions("/work").cookies).toBeUndefined();
  });

  it("copies a read-only cookie secret independently for concurrent jobs", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "instagram-cookie-test-"));
    const source = path.join(root, "source.txt");
    const first = path.join(root, "first");
    const second = path.join(root, "second");
    await Promise.all([
      writeFile(source, "# Netscape HTTP Cookie File\nsessionid=secret", {
        mode: 0o400,
      }),
      mkdir(first),
      mkdir(second),
    ]);

    try {
      const [firstCopy, secondCopy] = await Promise.all([
        copyInstagramCookieSecret(first, source),
        copyInstagramCookieSecret(second, source),
      ]);
      expect(firstCopy).not.toBe(secondCopy);
      expect(await readFile(firstCopy!, "utf8")).toContain("sessionid=secret");
      expect(await readFile(secondCopy!, "utf8")).toContain("sessionid=secret");

      // Simulate yt-dlp rewriting one job's jar: the mounted source and the
      // other concurrent job remain untouched.
      await writeFile(firstCopy!, "rewritten by yt-dlp");
      expect(await readFile(source, "utf8")).toContain("sessionid=secret");
      expect(await readFile(secondCopy!, "utf8")).toContain("sessionid=secret");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("Instagram yt-dlp error mapping", () => {
  it("fails cookie/login and non-video errors without retrying", () => {
    expect(
      mapYtDlpError(new Error("login required"), "private video"),
    ).toMatchObject({
      name: "PermanentError",
      userMessage: { key: "inbox:error.instagramLoginRequired" },
    });
    expect(mapYtDlpError(new Error("HTTP Error 403"), "")).toMatchObject({
      name: "PermanentError",
      userMessage: { key: "inbox:error.instagramLoginRequired" },
    });
    expect(
      mapYtDlpError(new Error("There is no video in this post"), ""),
    ).toMatchObject({
      name: "PermanentError",
      userMessage: { key: "inbox:error.instagramNoVideo" },
    });
    expect(mapYtDlpError(new Error("HTTP Error 404"), "")).toMatchObject({
      name: "PermanentError",
      userMessage: { key: "inbox:error.instagramNoVideo" },
    });
  });

  it("maps YouTube access errors to the YouTube message", () => {
    expect(
      mapYtDlpError(
        new Error("Sign in to confirm you're not a bot"),
        "",
        "youtube",
      ),
    ).toMatchObject({
      name: "PermanentError",
      userMessage: { key: "inbox:error.youtubeLoginRequired" },
    });
  });

  it("retries rate limits and unknown extractor breakage", () => {
    expect(mapYtDlpError(new Error("HTTP Error 429"), "")).toMatchObject({
      name: "TransientError",
    });
    expect(mapYtDlpError(new Error("extractor changed"), "")).toMatchObject({
      name: "TransientError",
    });
  });
});
