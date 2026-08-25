import { describe, expect, it, vi } from "vitest";

import { OpenAIProvider } from "../../src/ai/provider.js";
import { OpenAITranscriptionProvider } from "../../src/ai/transcription.js";

function providerReturning(response: unknown): OpenAIProvider {
  return new OpenAIProvider({
    chat: {
      completions: {
        create: vi.fn().mockResolvedValue(response),
      },
    },
  } as never);
}

describe("OpenAITranscriptionProvider", () => {
  it("sends multipart audio and maps token usage", async () => {
    const create = vi.fn().mockResolvedValue({
      text: "Whisk two eggs.",
      usage: {
        type: "tokens",
        input_tokens: 11,
        output_tokens: 4,
        total_tokens: 15,
      },
    });
    const provider = new OpenAITranscriptionProvider({
      audio: { transcriptions: { create } },
    } as never);

    await expect(
      provider.transcribe({
        model: "gpt-transcribe-fixture",
        audio: Buffer.from("audio"),
        filename: "recipe.mp3",
        mime: "audio/mpeg",
        prompt: "Recipe narration",
      }),
    ).resolves.toEqual({
      text: "Whisk two eggs.",
      model: "gpt-transcribe-fixture",
      inputTokens: 11,
      outputTokens: 4,
    });
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "gpt-transcribe-fixture",
        response_format: "json",
        temperature: 0,
        prompt: "Recipe narration",
        file: expect.objectContaining({
          name: "recipe.mp3",
          type: "audio/mpeg",
        }),
      }),
    );
  });
});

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
