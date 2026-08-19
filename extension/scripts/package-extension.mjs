import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const extensionRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = resolve(extensionRoot, "dist");
const target =
  process.env.EXTENSION_BROWSER === "firefox" ? "firefox" : "chrome";
const archiveName =
  target === "firefox"
    ? "breadcrumb-extension-firefox.zip"
    : "breadcrumb-extension.zip";
const temporaryArchive = resolve(extensionRoot, `.breadcrumb-${target}.zip`);
const archive = resolve(dist, archiveName);

if (!existsSync(dist)) {
  throw new Error("Vite did not produce extension/dist");
}

mkdirSync(dirname(archive), { recursive: true });
rmSync(temporaryArchive, { force: true });
rmSync(archive, { force: true });

// Build from inside dist so manifest.json is at the archive root. The archive
// itself lives outside that directory while zip scans it, so it cannot include
// itself recursively.
execFileSync("zip", ["-qr", temporaryArchive, "."], {
  cwd: dist,
  stdio: "ignore",
});
renameSync(temporaryArchive, archive);
process.stdout.write(`Created ${archive}\n`);
