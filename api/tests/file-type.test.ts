import { describe, expect, it } from "vitest";

import { fileTypeFromPath } from "../src/file-type.js";

describe("fileTypeFromPath", () => {
  it("detects a file through the stream API used by standalone builds", async () => {
    await expect(
      fileTypeFromPath("tests/fixtures/images/thumbnail.heic"),
    ).resolves.toMatchObject({
      ext: "heic",
      mime: "image/heic",
    });
  });
});
