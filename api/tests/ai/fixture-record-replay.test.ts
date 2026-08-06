import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { recordOrReplay } from "../helpers/ai-fixtures.js";

/**
 * RECORD=1 mechanism proof (raz.27 #2).
 *
 * Default run: replays the committed fixture offline — zero network access.
 *   RECORD=1 bun --filter ./api test   (with BREADCRUMB_LLM_BASE_URL + key)
 * rewrites api/tests/fixtures/ai/record-demo.json from the real provider,
 * redacting secrets on write.
 *
 * The fixture's response content is opaque to the harness — replay fidelity
 * is about the call SEQUENCE, not the payload. Failure-path fixtures
 * (structured-double-fail.json & co) are hand-authored by nature and stay
 * committed.
 */
const FIXTURE = fileURLToPath(
  new URL("../fixtures/ai/record-demo.json", import.meta.url),
);

describe("AI fixture record/replay (raz.27 #2)", () => {
  it("replays the committed fixture offline by default", async () => {
    const result = await recordOrReplay(FIXTURE, (client) =>
      client.chat({
        model: "fixture-model",
        messages: [{ role: "user", content: "ping" }],
      }),
    );
    expect(result.content).toBe("pong");
  });

  it("throws when a fixture is exhausted (recording mismatch guard)", async () => {
    await expect(
      recordOrReplay(FIXTURE, async (client) => {
        await client.chat({
          model: "x",
          messages: [{ role: "user", content: "1" }],
        });
        // Second call: no fixture entry left -> loud failure, no silent pass.
        return client.chat({
          model: "x",
          messages: [{ role: "user", content: "2" }],
        });
      }),
    ).rejects.toThrow(/fixture exhausted/);
  });
});
