import { createReadStream } from "node:fs";
import { Readable } from "node:stream";

import {
  fileTypeFromStream,
  type FileTypeOptions,
  type FileTypeResult,
} from "file-type";

/**
 * Detect a file without file-type's path helper. Its file helper performs a
 * runtime import of `strtok3`, which Bun leaves unresolved in compiled
 * single-file executables. The stream API uses the statically bundled core
 * entry instead and only reads as much of the file as detection needs.
 */
export function fileTypeFromPath(
  filePath: string,
  options?: FileTypeOptions,
): Promise<FileTypeResult | undefined> {
  return fileTypeFromStream(
    Readable.toWeb(createReadStream(filePath)),
    options,
  );
}
