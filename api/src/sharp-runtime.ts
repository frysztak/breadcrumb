import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

import {
  libvipsAssetPath,
  libvipsFileName,
  sharpAddonAssetPath,
  sharpAddonFileName,
  sharpRuntimePlatform,
} from "./sharp-assets.js";

type EmbeddedFile = Blob & { name: string };
type BunRuntime = {
  embeddedFiles?: readonly EmbeddedFile[];
};

declare global {
  var __breadcrumbSharpNativePath: string | undefined;
}

/**
 * Prepare Sharp's native files when running from the compiled API binary.
 *
 * Bun embeds the files in the executable, but a native addon cannot resolve
 * its libvips SONAME from Bun's virtual filesystem. Extract both files into
 * the package-relative layout expected by Sharp's prebuilt addon's RPATH,
 * then let the Sharp loader require the extracted addon.
 */
export async function prepareSharpRuntime(): Promise<void> {
  const bun = (globalThis as typeof globalThis & { Bun?: BunRuntime }).Bun;
  const embeddedFiles = bun?.embeddedFiles;
  if (
    embeddedFiles === undefined ||
    embeddedFiles.length === 0 ||
    sharpAddonAssetPath === undefined ||
    sharpAddonFileName === undefined ||
    libvipsAssetPath === undefined ||
    libvipsFileName === undefined ||
    sharpRuntimePlatform === undefined
  ) {
    return;
  }

  const addonAsset = findEmbeddedFile(embeddedFiles, sharpAddonAssetPath);
  const libvipsAsset = findEmbeddedFile(embeddedFiles, libvipsAssetPath);
  if (addonAsset === undefined || libvipsAsset === undefined) {
    throw new Error("compiled Sharp assets are missing from the API binary");
  }

  const root = await mkdtemp(join(tmpdir(), "breadcrumb-sharp-"));
  const addonPath = join(
    root,
    "node_modules",
    "@img",
    `sharp-${sharpRuntimePlatform}`,
    "lib",
    sharpAddonFileName,
  );
  const libvipsPath = join(
    root,
    "node_modules",
    "@img",
    `sharp-libvips-${sharpRuntimePlatform}`,
    "lib",
    libvipsFileName,
  );

  await mkdir(dirname(addonPath), { recursive: true });
  await mkdir(dirname(libvipsPath), { recursive: true });
  await Promise.all([
    writeEmbeddedFile(addonPath, addonAsset),
    writeEmbeddedFile(libvipsPath, libvipsAsset),
  ]);

  globalThis.__breadcrumbSharpNativePath = addonPath;
}

function findEmbeddedFile(
  files: readonly EmbeddedFile[],
  assetPath: string,
): EmbeddedFile | undefined {
  const assetName = basename(assetPath);
  return files.find(
    (file) => file.name === assetName || assetPath.endsWith(`/${file.name}`),
  );
}

async function writeEmbeddedFile(
  path: string,
  file: EmbeddedFile,
): Promise<void> {
  await writeFile(path, Buffer.from(await file.arrayBuffer()));
}
