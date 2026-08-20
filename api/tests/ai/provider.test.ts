import { describe, expect, it, vi } from "vitest";

import { OpenAIProvider } from "../../src/ai/provider.js";

function providerReturning(response: unknown): OpenAIProvider {
  return new OpenAIProvider({
    chat: {
      completions: {
        create: vi.fn().mockResolvedValue(response),
      },
    },
  } as never);
}

describe("OpenAIProvider", () => {
  it("explains provider error envelopes without choices", async () => {
    const provider = providerReturning({
      error: { code: 400, message: "structured output is unsupported" },
    });

    await expect(
      provider.chat({ model: "fixture", messages: [] }),
    ).rejects.toThrow(
      "LLM provider returned no completion choices (400: structured output is unsupported)",
    );
  });

  it("rejects an empty completion instead of returning invalid structured output", async () => {
    const provider = providerReturning({ choices: [] });

    await expect(
      provider.chat({ model: "fixture", messages: [] }),
    ).rejects.toThrow("LLM provider returned no completion choices");
  });
});
