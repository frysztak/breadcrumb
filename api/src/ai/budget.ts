import { config } from "../config.js";
import { AppError } from "../errors.js";
import { instanceTokensSince, userTokensSince } from "./usage.js";

/**
 * Per-user daily token budget and per-instance daily ceiling (T7.5). Checked
 * BEFORE any HTTP request is made; exceeding fails the call so the job fails
 * with a clear inbox message instead of queueing forever. Budgets cover
 * embeddings too (callers pass the same limits).
 *
 * Defaults come from config (generous); tests may pass tighter limits.
 */
export interface BudgetLimits {
  userDailyTokens?: number;
  instanceCeilingTokens?: number;
}

export async function assertBudget(
  userId: string | undefined,
  limits: BudgetLimits = {},
): Promise<void> {
  const since = startOfUtcDay(new Date());
  const ceiling =
    limits.instanceCeilingTokens ?? config.AI_INSTANCE_DAILY_TOKEN_CEILING;
  const budget =
    userId === undefined
      ? undefined
      : (limits.userDailyTokens ?? config.AI_USER_DAILY_TOKEN_BUDGET);

  // Independent read-only queries: run in parallel (one round-trip).
  const [instanceUsed, userUsed] = await Promise.all([
    instanceTokensSince(since),
    userId === undefined ? Promise.resolve(0) : userTokensSince(userId, since),
  ]);

  // A limit of 0 DISABLES the check (config contract: "0 disables").
  if (ceiling > 0 && instanceUsed >= ceiling) {
    throw new AppError(
      "RATE_LIMITED",
      `instance-wide daily AI token ceiling reached (${ceiling.toLocaleString()} tokens) — try again tomorrow or ask your admin to raise AI_INSTANCE_DAILY_TOKEN_CEILING`,
    );
  }

  if (budget !== undefined && budget > 0 && userUsed >= budget) {
    throw new AppError(
      "RATE_LIMITED",
      `your daily AI token budget is used up (${budget.toLocaleString()} tokens) — try again tomorrow or ask your admin to raise AI_USER_DAILY_TOKEN_BUDGET`,
    );
  }
}

/** Start of the current UTC day — budget buckets roll over at UTC midnight. */
export function startOfUtcDay(now: Date): Date {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
}
