import { beforeAll, describe, expect, it } from "vitest";

import { useRollback, useTestDb } from "../harness/db.js";

/**
 * settings.capabilities (breadcrumb-2dn.10): the instance-mode surface the
 * capture screen and the settings screen share (TECH_DESIGN T7.2 — a
 * silently degraded instance reads as "the app is bad").
 *
 * The harness boots config from the worker's env with no model variables,
 * so the assertions here pin the DEFAULT (degraded) shape: no vision, no
 * transcription, no embeddings, primary language "en". The hasVision=true path is exercised
 * by the UI stories; the mapping is a one-liner over config.
 */

useRollback();

let db: Awaited<ReturnType<typeof useTestDb>>["db"];
let caller: ReturnType<
  (typeof import("../harness/caller.js"))["callAs"]
>;

beforeAll(async () => {
  ({ db } = await useTestDb());
  // Dynamic imports only: factories -> config snapshots the env, which must
  // be the harness's container URI (harness boot order convention).
  const { makeUser } = await import("../harness/factories.js");
  const { callAs } = await import("../harness/caller.js");
  const user = await makeUser(db);
  caller = callAs(user, db);
}, 180_000);

describe("settings.capabilities", () => {
  it("reports the instance mode: vision/embeddings availability + primary language", async () => {
    const caps = await caller.settings.capabilities();
    expect(caps).toEqual({
      hasVision: false,
      hasEmbeddings: false,
      hasTranscription: false,
      primaryLanguage: "en",
    });
  });

  it("requires auth", async () => {
    const { callAs } = await import("../harness/caller.js");
    const anon = callAs(null, db);
    await expect(anon.settings.capabilities()).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
  });
});
