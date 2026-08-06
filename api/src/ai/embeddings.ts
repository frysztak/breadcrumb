import { config } from "../config.js";
import { assertBudget, type BudgetLimits } from "./budget.js";
import { getProvider } from "./client.js";
import type { AiProvider } from "./provider.js";
import { estimateCostMicros, recordUsage } from "./usage.js";

export interface EmbedOptions {
  userId?: string;
  jobId?: string;
  budget?: BudgetLimits;
  provider?: AiProvider;
}

const BATCH_SIZE = 64; // T7.2: max 64 inputs per request
const BATCH_DELAY_MS = 100; // gentle rate limit between batches

/**
 * Embedding provider access (TECH_DESIGN T7.2). Returns null when
 * EMBEDDING_MODEL is unset — callers must treat null as "skip, not fail" (the
 * embed pipeline step and the food-matching cascade both degrade, never
 * crash, without embeddings). Batches at 64/request and rate-limits between
 * batches. Budgets cover embeddings too.
 */
export async function embed(
  texts: string[],
  opts: EmbedOptions = {},
): Promise<number[][] | null> {
  const model = config.EMBEDDING_MODEL;
  if (model === undefined) return null; // skip, not fail (T7.2)
  if (texts.length === 0) return [];

  await assertBudget(opts.userId, opts.budget);
  const provider = opts.provider ?? getProvider();

  const result: number[][] = [];
  for (let i = 0; i < texts.length; i += BATCH_SIZE) {
    const batch = texts.slice(i, i + BATCH_SIZE);
    const resp = await provider.embed({ model, inputs: batch });
    await recordUsage({
      userId: opts.userId,
      jobId: opts.jobId,
      task: "embed",
      model: resp.model,
      promptTokens: resp.promptTokens,
      completionTokens: null,
      costMicros: estimateCostMicros(resp.model, resp.promptTokens, null),
    });
    result.push(...resp.embeddings);
    if (i + BATCH_SIZE < texts.length) {
      await sleep(BATCH_DELAY_MS);
    }
  }
  return result;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
