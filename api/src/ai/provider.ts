import OpenAI from "openai";

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  /** Structured output: provider-native json_schema response format. */
  responseFormat?: {
    type: "json_schema";
    name: string;
    schema: Record<string, unknown>;
  };
  maxTokens?: number;
}

export interface ChatResponse {
  /** Raw text content of the chosen completion (JSON for structured calls). */
  content: string;
  /** Model actually used (may differ from requested for aliases). */
  model: string;
  promptTokens: number | null;
  completionTokens: number | null;
  /** Provider-reported charge in micro-USD, when available. */
  costMicros?: number;
}

export interface EmbedRequest {
  model: string;
  inputs: string[];
}

export interface EmbedResponse {
  /** One vector per input, same order. */
  embeddings: number[][];
  model: string;
  promptTokens: number | null;
  /** Provider-reported charge in micro-USD, when available. */
  costMicros?: number;
}

export type ChatMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string | ContentPart[] }
  // The model's own previous output — needed for repair retries to see what
  // it produced, rather than regenerating blind.
  | { role: "assistant"; content: string };

export type ContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

export interface AiProvider {
  chat(req: ChatRequest): Promise<ChatResponse>;
  embed(req: EmbedRequest): Promise<EmbedResponse>;
}

const EMBEDDING_DIMENSIONS = 1024; // T7.2: 1024-dim, BGE-M3 class

function providerFailureMessage(response: unknown): string {
  if (response !== null && typeof response === "object") {
    const error = (response as { error?: unknown }).error;
    if (error !== null && typeof error === "object") {
      const message = (error as { message?: unknown }).message;
      const code = (error as { code?: unknown }).code;
      if (
        typeof message === "string" &&
        (typeof code === "string" || typeof code === "number")
      ) {
        return `LLM provider returned no completion choices (${String(code)}: ${message})`;
      }
      if (typeof message === "string") {
        return `LLM provider returned no completion choices (${message})`;
      }
    }
    if (typeof error === "string") {
      return `LLM provider returned no completion choices (${error})`;
    }
  }
  return "LLM provider returned no completion choices";
}

/** OpenAI-compatible implementation (OpenAI, Anthropic, OpenRouter, Ollama, vLLM). */
export class OpenAIProvider implements AiProvider {
  constructor(private readonly client: OpenAI) {}

  async chat(req: ChatRequest): Promise<ChatResponse> {
    const completion = await this.client.chat.completions.create({
      model: req.model,
      messages:
        req.messages as OpenAI.Chat.Completions.ChatCompletionMessageParam[],
      max_tokens: req.maxTokens,
      ...(req.responseFormat && {
        response_format: {
          type: "json_schema",
          json_schema: {
            name: req.responseFormat.name,
            schema: req.responseFormat.schema,
            strict: true,
          },
        },
      }),
    });
    const choice = completion.choices?.[0];
    if (choice === undefined) {
      throw new Error(providerFailureMessage(completion));
    }
    const content = choice.message.content;
    if (typeof content !== "string") {
      throw new Error(
        "LLM provider returned a completion without message content",
      );
    }
    const reportedCostMicros = costMicrosFromUsage(completion.usage);
    const costMicros =
      reportedCostMicros ?? (await this.openRouterCostMicros(completion.id));
    return {
      content,
      model: completion.model,
      promptTokens: completion.usage?.prompt_tokens ?? null,
      completionTokens: completion.usage?.completion_tokens ?? null,
      ...(costMicros === undefined ? {} : { costMicros }),
    };
  }

  async embed(req: EmbedRequest): Promise<EmbedResponse> {
    const res = await this.client.embeddings.create({
      model: req.model,
      input: req.inputs,
      dimensions: EMBEDDING_DIMENSIONS,
    });
    const costMicros = costMicrosFromUsage(res.usage);
    return {
      embeddings: res.data.map((d) => d.embedding),
      model: res.model,
      promptTokens: res.usage?.prompt_tokens ?? null,
      ...(costMicros === undefined ? {} : { costMicros }),
    };
  }

  /** OpenRouter keeps the billed amount on its generation record. The lookup
   * is best-effort: a billing metadata outage must not turn a successful model
   * call into a failed import. */
  private async openRouterCostMicros(
    generationId: string | undefined,
  ): Promise<number | undefined> {
    if (
      !isOpenRouter(this.client) ||
      typeof generationId !== "string" ||
      generationId.length === 0
    ) {
      return undefined;
    }
    try {
      const response = await this.client.get<OpenRouterGenerationResponse>(
        "/generation",
        {
          query: { id: generationId },
          maxRetries: 0,
          timeout: 5_000,
        },
      );
      return costMicrosFromUsd(response.data?.total_cost);
    } catch {
      return undefined;
    }
  }
}

interface OpenRouterGenerationResponse {
  data?: {
    total_cost?: unknown;
  };
}

function isOpenRouter(client: OpenAI): boolean {
  try {
    return new URL(client.baseURL).hostname === "openrouter.ai";
  } catch {
    return false;
  }
}

export function costMicrosFromUsage(usage: unknown): number | undefined {
  if (usage === null || typeof usage !== "object") return undefined;
  return costMicrosFromUsd((usage as Record<string, unknown>).cost);
}

/** Convert a provider's USD amount to the ledger's integer micro-USD unit. */
export function costMicrosFromUsd(value: unknown): number | undefined {
  const dollars =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim() !== ""
        ? Number(value)
        : Number.NaN;
  if (!Number.isFinite(dollars) || dollars < 0) return undefined;
  return Math.round(dollars * 1_000_000);
}
