import { describe, expect, it } from "vitest";

import { AppError } from "../../src/errors.js";
import {
  IMPORT_ERROR_KEYS,
  PermanentError,
  TransientError,
  userReadableMessage,
  userMessageText,
} from "../../src/jobs/retry.js";

describe("structured import errors", () => {
  it("maps failure classes, preserves handler details, and renders log fallbacks", () => {
    const cases = [
      [
        new PermanentError("x"),
        undefined,
        { key: IMPORT_ERROR_KEYS.permanent, text: "x" },
      ],
      [
        new AppError("MODEL_NOT_CONFIGURED", "no model"),
        undefined,
        { key: IMPORT_ERROR_KEYS.modelNotConfigured, text: "no model" },
      ],
      [
        new Error("boom"),
        { exhausted: true },
        { key: IMPORT_ERROR_KEYS.exhausted },
      ],
      [
        new TransientError("temporary"),
        undefined,
        { key: IMPORT_ERROR_KEYS.transient },
      ],
      [
        Object.assign(new Error("429"), { status: 429 }),
        undefined,
        { key: IMPORT_ERROR_KEYS.busy },
      ],
      [
        Object.assign(new Error("502"), { status: 502 }),
        undefined,
        { key: IMPORT_ERROR_KEYS.server },
      ],
      [
        Object.assign(new Error("400"), { status: 400 }),
        undefined,
        { key: IMPORT_ERROR_KEYS.rejected },
      ],
      [new Error("unknown"), undefined, { key: IMPORT_ERROR_KEYS.unknown }],
    ] as const;
    for (const [error, options, expected] of cases) {
      expect(userReadableMessage(error, options)).toEqual(expected);
    }

    const supplied = new PermanentError("raw detail", {
      key: "inbox:error.duplicate",
      params: { count: 2 },
    });
    expect(userReadableMessage(supplied)).toEqual({
      key: "inbox:error.duplicate",
      params: { count: 2 },
      text: "raw detail",
    });
    expect(userMessageText({ key: IMPORT_ERROR_KEYS.exhausted })).toContain(
      "several tries",
    );
    expect(userMessageText({ key: "inbox:error.duplicate" })).toBe(
      "inbox:error.duplicate",
    );
  });
});
