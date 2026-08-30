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
