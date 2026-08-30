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
        cost: 0.000011,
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
      costMicros: 11,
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
  it("maps a provider-reported usage cost", async () => {
    const get = vi.fn();
    const provider = new OpenAIProvider({
      baseURL: "https://openrouter.ai/api/v1",
      chat: {
        completions: {
          create: vi.fn().mockResolvedValue({
            id: "gen-direct-cost",
            model: "google/gemma-4-31b-it",
            choices: [{ message: { content: "{}" } }],
            usage: {
              prompt_tokens: 1,
              completion_tokens: 2,
              cost: 0.000123,
            },
          }),
        },
      },
      get,
    } as never);

    await expect(
      provider.chat({ model: "fixture", messages: [] }),
    ).resolves.toMatchObject({
      costMicros: 123,
    });
    expect(get).not.toHaveBeenCalled();
  });

  it("looks up OpenRouter generation cost when usage omits it", async () => {
    const get = vi.fn().mockResolvedValue({
      data: { total_cost: 0.000456 },
    });
    const provider = new OpenAIProvider({
      baseURL: "https://openrouter.ai/api/v1",
      chat: {
        completions: {
          create: vi.fn().mockResolvedValue({
            id: "gen-lookup-cost",
            model: "google/gemma-4-31b-it",
            choices: [{ message: { content: "{}" } }],
            usage: { prompt_tokens: 1, completion_tokens: 2 },
          }),
        },
      },
      get,
    } as never);

    await expect(
      provider.chat({ model: "fixture", messages: [] }),
    ).resolves.toMatchObject({
      costMicros: 456,
    });
    expect(get).toHaveBeenCalledWith("/generation", {
      query: { id: "gen-lookup-cost" },
      maxRetries: 0,
      timeout: 5_000,
    });
  });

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
