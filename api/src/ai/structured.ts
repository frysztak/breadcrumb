import { z } from "zod";

import { AppError } from "../errors.js";
import { assertBudget, type BudgetLimits } from "./budget.js";
import { getProvider, modelFor, type AiTask } from "./client.js";
import type {
  AiProvider,
  ChatMessage,
  ChatResponse,
  ContentPart,
} from "./provider.js";
import { estimateCostMicros, recordUsage } from "./usage.js";

export interface CallStructuredOptions<T> {
  task: AiTask;
  /** The single source of truth: used for the provider schema AND validation. */
  schema: z.ZodType<T>;
  system: string;
  user: string;
  /** Data URLs (base64) of images to attach to the user message (vision). */
  images?: Array<{ dataUrl: string }>;
  maxTokens?: number;
  userId?: string;
  jobId?: string;
  budget?: BudgetLimits;
  /** Test seam: substitute a Recording/Replay provider. */
  provider?: AiProvider;
}

const MAX_ATTEMPTS = 2; // initial call + ONE repair retry (T7.1)

/**
 * The only way to call a chat model (TECH_DESIGN T7.1). No free-text parsing
 * of model output anywhere in the codebase: the Zod schema is converted to the
 * provider's json_schema response format, and the reply is validated with the
 * SAME schema. On validation failure, one repair retry feeds the validation
 * error back; a second failure is a permanent error.
 *
 * Writes an ai_usage row on every call that reaches the wire — including
 * failed ones — and enforces the daily budgets before the first request.
 */
export async function callStructured<T>(
  opts: CallStructuredOptions<T>,
): Promise<T> {
  const { task, schema } = opts;
  const model = modelFor(task);
  await assertBudget(opts.userId, opts.budget);

  const provider = opts.provider ?? getProvider();
  const jsonSchema = z.toJSONSchema(schema, { target: "openAI" });
  const messages: ChatMessage[] = [
    { role: "system", content: opts.system },
    { role: "user", content: buildUserContent(opts.user, opts.images) },
  ];
  const responseFormat = {
    type: "json_schema" as const,
    name: "result",
    schema: jsonSchema,
  };

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const resp = await callAndRecord(
      provider,
      { model, messages, responseFormat, maxTokens: opts.maxTokens },
      opts,
    );

    const parsed = parseWithSchema(schema, resp.content);
    if (parsed.success) return parsed.data;

    if (attempt === MAX_ATTEMPTS) {
      throw new AppError(
        "VALIDATION",
        `model output failed validation after one repair retry: ${parsed.error}`,
      );
    }
    // Feed the model BOTH its own invalid output (assistant turn) and the
    // validation error, so the repair retry can fix the specific failure
    // instead of regenerating from scratch.
    messages.push({ role: "assistant", content: resp.content });
    messages.push({
      role: "user",
      content: `Your previous response did not match the required schema.\nValidation error: ${parsed.error}\nRespond with corrected JSON that conforms exactly to the schema.`,
    });
  }
  // Unreachable: MAX_ATTEMPTS iterations always return or throw above.
  throw new AppError("VALIDATION", "unreachable");
}

async function callAndRecord(
  provider: AiProvider,
  req: Parameters<AiProvider["chat"]>[0],
  opts: Pick<CallStructuredOptions<unknown>, "task" | "userId" | "jobId">,
): Promise<ChatResponse> {
  let resp: ChatResponse;
  try {
    resp = await provider.chat(req);
  } catch (err) {
    // The HTTP call itself failed (network, provider 5xx, ...). It still cost
    // money; record what we know. Retrying is the jobs layer's job (raz.12).
    await recordUsage({
      userId: opts.userId,
      jobId: opts.jobId,
      task: opts.task,
      model: req.model,
      promptTokens: null,
      completionTokens: null,
      costMicros: null,
    });
    throw err;
  }
  await recordUsage({
    userId: opts.userId,
    jobId: opts.jobId,
    task: opts.task,
    model: resp.model,
    promptTokens: resp.promptTokens,
    completionTokens: resp.completionTokens,
    costMicros: estimateCostMicros(
      resp.model,
      resp.promptTokens,
      resp.completionTokens,
    ),
  });
  return resp;
}

function buildUserContent(
  text: string,
  images: Array<{ dataUrl: string }> | undefined,
): string | ContentPart[] {
  if (images === undefined || images.length === 0) return text;
  const parts: ContentPart[] = [
    { type: "text", text },
    ...images.map((img) => ({
      type: "image_url" as const,
      image_url: { url: img.dataUrl },
    })),
  ];
  return parts;
}

function parseWithSchema<T>(
  schema: z.ZodType<T>,
  content: string,
): { success: true; data: T } | { success: false; error: string } {
  let json: unknown;
  try {
    json = JSON.parse(content);
  } catch {
    return { success: false, error: "response was not valid JSON" };
  }
  const result = schema.safeParse(json);
  if (result.success) return { success: true, data: result.data };
  return { success: false, error: formatZodError(result.error) };
}

/** Compact, readable Zod issue list (path: message), capped to keep the
 * repair prompt small. */
function formatZodError(error: z.ZodError): string {
  const lines = error.issues
    .slice(0, 5)
    .map((i) => `- ${i.path.join(".") || "(root)"}: ${i.message}`);
  return lines.join("\n");
}
