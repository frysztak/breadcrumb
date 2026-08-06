import { and, eq, gte, sql } from "drizzle-orm";

import { db } from "../db/client.js";
import { aiUsage, type NewAiUsage } from "../db/schema/index.js";

const TOTAL_TOKENS = sql<number>`coalesce(${aiUsage.promptTokens}, 0) + coalesce(${aiUsage.completionTokens}, 0)`;

/**
 * Writes an ai_usage row (T7.5). Called for EVERY model call, including
 * failed ones — a failed call still cost money. Budget-blocked calls never
 * reach the wire and deliberately write nothing.
 */
export async function recordUsage(row: NewAiUsage): Promise<void> {
  await db.insert(aiUsage).values(row);
}

/** Tokens consumed by one user since `since` (for the per-user daily budget). */
export async function userTokensSince(
  userId: string,
  since: Date,
): Promise<number> {
  const rows = await db
    .select({ total: sql<number>`coalesce(sum(${TOTAL_TOKENS}), 0)` })
    .from(aiUsage)
    .where(and(eq(aiUsage.userId, userId), gte(aiUsage.createdAt, since)));
  return rows[0]?.total ?? 0;
}

/** Tokens consumed instance-wide since `since` (for the instance ceiling). */
export async function instanceTokensSince(since: Date): Promise<number> {
  const rows = await db
    .select({ total: sql<number>`coalesce(sum(${TOTAL_TOKENS}), 0)` })
    .from(aiUsage)
    .where(gte(aiUsage.createdAt, since));
  return rows[0]?.total ?? 0;
}

/**
 * Estimated cost in micro-USD for a call, from per-model list prices per 1M
 * tokens. Unknown models -> null (no price data). Null tokens -> null.
 */
export function estimateCostMicros(
  model: string,
  promptTokens: number | null,
  completionTokens: number | null,
): number | null {
  if (promptTokens === null && completionTokens === null) return null;
  const price = priceForModel(model);
  if (price === undefined) return null;
  const p = promptTokens ?? 0;
  const c = completionTokens ?? 0;
  // USD per 1M tokens * 1e6 micros/USD: cost_micros = tokens * price_per_1M.
  return Math.round(p * price.input + c * price.output);
}

// List prices (USD per 1M tokens), matched by model prefix. Keep to common
// classes; unknown models simply get NULL cost. Add rows as they're used.
const PRICES: Array<{ prefix: string; input: number; output: number }> = [
  { prefix: "gpt-4.1-mini", input: 0.4, output: 1.6 },
  { prefix: "gpt-4.1", input: 2, output: 8 },
  { prefix: "gpt-4o-mini", input: 0.15, output: 0.6 },
  { prefix: "gpt-4o", input: 2.5, output: 10 },
  { prefix: "claude-3-7-sonnet", input: 3, output: 15 },
  { prefix: "claude-3-5-sonnet", input: 3, output: 15 },
  { prefix: "text-embedding-3-large", input: 0.13, output: 0 },
  { prefix: "text-embedding-3-small", input: 0.02, output: 0 },
  // Local/self-hosted: roughly free at the margin.
  { prefix: "bge-m3", input: 0, output: 0 },
];

function priceForModel(
  model: string,
): { input: number; output: number } | undefined {
  const name = model.toLowerCase();
  return PRICES.find((p) => name.startsWith(p.prefix));
}
