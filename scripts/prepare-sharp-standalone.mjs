import { createRequire } from "node:module";
import {
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

const projectRoot = resolve(import.meta.dirname, "..");
const apiEntry = resolve(projectRoot, "api/src/main.ts");
const apiRequire = createRequire(apiEntry);
const sharpEntry = realpathSync(apiRequire.resolve("sharp"));
const sharpRequire = createRequire(sharpEntry);
const detectLibc = sharpRequire("detect-libc");
const runtimeLibc =
  globalThis.process.platform === "linux" && detectLibc.isNonGlibcLinuxSync()
    ? detectLibc.familySync()
    : "";
const runtimePlatform = `${globalThis.process.platform}${runtimeLibc}-${globalThis.process.arch}`;
const sharpRoot = resolve(dirname(sharpEntry), "..");

const nativePackageEntry = realpathSync(
  sharpRequire.resolve(`@img/sharp-${runtimePlatform}/sharp.node`),
);
const nativePackageRoot = dirname(nativePackageEntry);
const nativeFileName = readdirSync(join(nativePackageRoot, "lib")).find(
  (name) => name.endsWith(".node"),
);
if (nativeFileName === undefined) {
  throw new Error(`Sharp native addon not found for ${runtimePlatform}`);
}
const nativePath = join(nativePackageRoot, "lib", nativeFileName);

const libvipsPath = realpathSync(
  sharpRequire.resolve(`@img/sharp-libvips-${runtimePlatform}/binary`),
);
const libvipsFileName = basename(libvipsPath);

// Bun's compiler only embeds these files when it sees direct file imports. The
// checked-in no-op module remains in place for normal development; this
// generated replacement exists only in the Docker build stage.
const sharpAssetsPath = resolve(projectRoot, "api/src/sharp-assets.ts");
const sharpAssetsModule = [
  `import sharpAddonAsset from ${JSON.stringify(nativePath)} with { type: "file" };`,
  `import libvipsAsset from ${JSON.stringify(libvipsPath)} with { type: "file" };`,
  "",
  "export const sharpAddonAssetPath = sharpAddonAsset;",
  `export const sharpAddonFileName = ${JSON.stringify(nativeFileName)};`,
  "export const libvipsAssetPath = libvipsAsset;",
  `export const libvipsFileName = ${JSON.stringify(libvipsFileName)};`,
  `export const sharpRuntimePlatform = ${JSON.stringify(runtimePlatform)};`,
  "",
].join("\n");
writeFileSync(sharpAssetsPath, sharpAssetsModule);

// Sharp resolves optional native packages dynamically. Teach its loader about
// the physical path that sharp-runtime.ts creates from Bun.embeddedFiles.
const sharpFallback = `if (!sharp && globalThis.__breadcrumbSharpNativePath) {
  try {
    sharp = require(globalThis.__breadcrumbSharpNativePath);
  } catch (err) {
    errors.push(err);
  }
}
`;
for (const fileName of ["sharp.mjs", "sharp.cjs"]) {
  const sharpLoaderPath = join(sharpRoot, "dist", fileName);
  const contents = readFileSync(sharpLoaderPath, "utf8");
  if (contents.includes("__breadcrumbSharpNativePath")) continue;

  const marker = "if (!sharp) {";
  const markerIndex = contents.lastIndexOf(marker);
  if (markerIndex === -1) {
    throw new Error(`Sharp loader shape changed: ${sharpLoaderPath}`);
  }
  writeFileSync(
    sharpLoaderPath,
    contents.slice(0, markerIndex) +
      sharpFallback +
      contents.slice(markerIndex),
  );
}

globalThis.console.log(
  `prepared Sharp ${runtimePlatform} native addon and libvips for standalone build`,
);
