import OpenAI, { toFile } from "openai";

import { config } from "../config.js";
import { AppError } from "../errors.js";
import { assertBudget, type BudgetLimits } from "./budget.js";
import { costMicrosFromUsage } from "./provider.js";
import { recordUsage } from "./usage.js";

export interface TranscriptionRequest {
  model: string;
  audio: Buffer;
  filename: string;
  mime: string;
  prompt?: string;
}

export interface TranscriptionResponse {
  text: string;
  model: string;
  inputTokens: number | null;
  outputTokens: number | null;
  /** Provider-reported charge in micro-USD, when available. */
  costMicros?: number;
}

export interface TranscriptionProvider {
  transcribe(req: TranscriptionRequest): Promise<TranscriptionResponse>;
}

/** OpenAI-compatible /v1/audio/transcriptions provider. */
export class OpenAITranscriptionProvider implements TranscriptionProvider {
  constructor(private readonly client: OpenAI) {}

  async transcribe(req: TranscriptionRequest): Promise<TranscriptionResponse> {
    const response = await this.client.audio.transcriptions.create({
      file: await toFile(req.audio, req.filename, { type: req.mime }),
      model: req.model,
      response_format: "json",
      temperature: 0,
      ...(req.prompt === undefined ? {} : { prompt: req.prompt }),
    });
    if (typeof response.text !== "string") {
      throw new Error("transcription provider returned no text");
    }
    const usage = response.usage;
    const tokenUsage = usage?.type === "tokens" ? usage : undefined;
    const costMicros = costMicrosFromUsage(usage);
    return {
      text: response.text,
      model: req.model,
      inputTokens: tokenUsage?.input_tokens ?? null,
      outputTokens: tokenUsage?.output_tokens ?? null,
      ...(costMicros === undefined ? {} : { costMicros }),
    };
  }
}

let provider: TranscriptionProvider | undefined;

function getTranscriptionProvider(): TranscriptionProvider {
  if (provider !== undefined) return provider;
  if (config.TRANSCRIPTION_BASE_URL === undefined) {
    throw new AppError(
      "MODEL_NOT_CONFIGURED",
      "video transcription is not configured (TRANSCRIPTION_BASE_URL is unset)",
    );
  }
  const usesMainEndpoint =
    config.TRANSCRIPTION_BASE_URL === config.BREADCRUMB_LLM_BASE_URL;
  const apiKey =
    config.TRANSCRIPTION_API_KEY ??
    (usesMainEndpoint ? config.BREADCRUMB_LLM_API_KEY : undefined) ??
    "breadcrumb-local";
  provider = new OpenAITranscriptionProvider(
    new OpenAI({
      baseURL: config.TRANSCRIPTION_BASE_URL,
      apiKey,
      // The jobs layer owns retries/backoff. Bound one provider attempt so a
      // video task stays below the worker's stale-lock threshold.
      timeout: 5 * 60_000,
      maxRetries: 0,
    }),
  );
  return provider;
}

export interface TranscribeAudioOptions {
  audio: Buffer;
  filename?: string;
  mime?: string;
  prompt?: string;
  userId?: string;
  jobId?: string;
  budget?: BudgetLimits;
  provider?: TranscriptionProvider;
}

/**
 * Calls speech-to-text through the same budget/audit perimeter as chat and
 * embeddings. Duration-billed providers may not return token counts; those
 * calls still get an ai_usage row with the model/task and nullable tokens.
 */
export async function transcribeAudio(
  opts: TranscribeAudioOptions,
): Promise<string> {
  const model = config.MODEL_TRANSCRIPTION;
  if (model === undefined) {
    throw new AppError(
      "MODEL_NOT_CONFIGURED",
      "video transcription is not configured (MODEL_TRANSCRIPTION is unset)",
    );
  }
  await assertBudget(opts.userId, opts.budget);

  const transcriptionProvider = opts.provider ?? getTranscriptionProvider();
  let response: TranscriptionResponse;
  try {
    response = await transcriptionProvider.transcribe({
      model,
      audio: opts.audio,
      filename: opts.filename ?? "audio.mp3",
      mime: opts.mime ?? "audio/mpeg",
      prompt: opts.prompt,
    });
  } catch (err) {
    await recordUsage({
      userId: opts.userId,
      jobId: opts.jobId,
      task: "transcription",
      model,
      promptTokens: null,
      completionTokens: null,
      costMicros: null,
    });
    throw err;
  }

  await recordUsage({
    userId: opts.userId,
    jobId: opts.jobId,
    task: "transcription",
    model: response.model,
    promptTokens: response.inputTokens,
    completionTokens: response.outputTokens,
    // Transcription pricing can be duration-based. Use a provider-reported
    // amount when available; otherwise avoid a false token-price estimate.
    costMicros: response.costMicros ?? null,
  });
  return response.text.trim();
}

/** Test seam. Production configures the singleton from environment values. */
export function _setTranscriptionProviderForTests(
  next: TranscriptionProvider,
): void {
  provider = next;
}
