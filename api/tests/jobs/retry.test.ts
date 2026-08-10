import { describe, expect, it } from "vitest";

import { AppError } from "../../src/errors.js";
import {
  IMPORT_ERROR_KEYS,
  PermanentError,
  TransientError,
  userReadableMessage,
  userMessageText,
} from "../../src/jobs/retry.js";

/**
 * breadcrumb-raz.25 — last_error contract: a JSON-serialized UserMessage
 * (stable key + params), never prose in one language. Pure unit tests: the
 * DB write path is covered by tests/jobs/index.test.ts (which asserts the
 * serialized JSON on the row).
 */
describe("userReadableMessage (structured last_error)", () => {
  it("maps each failure class to a stable inbox:error.* key", () => {
    expect(userReadableMessage(new PermanentError("x"))).toEqual({
      key: IMPORT_ERROR_KEYS.permanent,
      text: "x",
    });
    expect(
      userReadableMessage(new AppError("MODEL_NOT_CONFIGURED", "no model")),
    ).toEqual({
      key: IMPORT_ERROR_KEYS.modelNotConfigured,
      text: "no model",
    });
    expect(
      userReadableMessage(new Error("boom"), { exhausted: true }),
    ).toEqual({ key: IMPORT_ERROR_KEYS.exhausted });
    expect(userReadableMessage(new TransientError("t"))).toEqual({
      key: IMPORT_ERROR_KEYS.transient,
    });
    expect(
      userReadableMessage(Object.assign(new Error("429"), { status: 429 })),
    ).toEqual({ key: IMPORT_ERROR_KEYS.busy });
    expect(
      userReadableMessage(Object.assign(new Error("502"), { status: 502 })),
    ).toEqual({ key: IMPORT_ERROR_KEYS.server });
    expect(
      userReadableMessage(Object.assign(new Error("400"), { status: 400 })),
    ).toEqual({ key: IMPORT_ERROR_KEYS.rejected });
    expect(userReadableMessage(new Error("??"))).toEqual({
      key: IMPORT_ERROR_KEYS.unknown,
    });
  });

  it("passes a handler-supplied structured key/params through", () => {
    const err = new PermanentError("raw detail", {
      key: "inbox:error.duplicate",
      params: { count: 2 },
    });
    expect(userReadableMessage(err)).toEqual({
      key: "inbox:error.duplicate",
      params: { count: 2 },
      text: "raw detail",
    });
  });

  it("renders English plain text for logs (fallback = the key)", () => {
    expect(userMessageText({ key: IMPORT_ERROR_KEYS.exhausted })).toContain(
      "several tries",
    );
    // Handler-supplied keys outside the catalogue fall back to the key.
    expect(userMessageText({ key: "inbox:error.duplicate" })).toBe(
      "inbox:error.duplicate",
    );
  });
});
