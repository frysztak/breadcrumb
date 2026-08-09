import { eq } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { z } from "zod";

import { db } from "../../db/client.js";
import { sessions, type Session } from "../../db/schema/index.js";
import { AppError } from "../../errors.js";
import {
  getReplay,
  subscribe,
  type BreadcrumbEvent,
} from "../../notifications/bus.js";
import { protectedProcedure, t } from "../init.js";

export type { BreadcrumbEvent } from "../../notifications/bus.js";

/**
 * The live SSE stream (breadcrumb-raz.14; the raz.24 heartbeat-only
 * plumbing proof grew its real emitters here).
 *
 * Wire contract: events are discriminated on `type` and carry an optional
 * `seq` — a per-user monotonic id that the client echoes back as `afterId`
 * when reconnecting (the Last-Event-ID contract; tRPC v11 has no native SSE
 * id support, so the id rides inside the payload). The web hook
 * (use-event-stream.ts) currently ignores unknown fields and subscribes
 * with no input; remembering the last seq and passing it on resubscribe is
 * the inbox UI's job (breadcrumb-2dn.11).
 *
 * SCOPING NOTE (review finding): seq is per-process (see bus.ts) — replay
 * is correct for the current single-instance deployment, not across an API
 * restart or multiple replicas.
 *
 * Heartbeat every HEARTBEAT_INTERVAL_MS defeats idle proxy timeouts
 * (acceptance: survives 60s idle). The same tick re-validates cookie
 * sessions so a revoked session (logout in another tab, changePassword's
 * revokeAllForUser, the daily cleanup sweep) ends the stream instead of
 * keeping a de-authorized connection alive indefinitely. The recheck runs
 * on that cadence in BOTH the idle and the event-draining paths — a
 * steadily-emitting job must not keep a revoked session's stream alive.
 */
const HEARTBEAT_INTERVAL_MS = 15_000;
const SESSION_RECHECK_MS = HEARTBEAT_INTERVAL_MS;
/**
 * Backpressure ceiling on the per-connection delivery queue (review
 * finding): a stalled SSE consumer (backgrounded tab, wedged proxy) during
 * a burst of events must not accumulate memory forever. Drop-oldest is safe
 * — the client recovers missed events via afterId replay on reconnect.
 */
const MAX_QUEUE = 500;

/** Event as delivered on the stream: the bus event plus its replay id. */
export type StreamEvent = BreadcrumbEvent & { seq?: string };

export const eventsRouter = t.router({
  stream: protectedProcedure
    .input(
      z.object({
        /** Last event seq the client saw; replays everything after it. */
        afterId: z.string().optional(),
      }),
    )
    .subscription(async function* ({
      ctx,
      signal,
      input,
    }): AsyncGenerator<StreamEvent> {
      // Subscribe BEFORE replaying (review finding): events published while
      // the replay yields — a slow consumer pulling a 100-entry backlog —
      // land in the queue instead of being missed by a connection that has
      // no subscriber yet. Anything queued with a seq already covered by
      // the replay snapshot is dropped afterwards (it was in the snapshot).
      const queue: Array<{ event: BreadcrumbEvent; seq: number | null }> = [];
      let wake: (() => void) | null = null;
      const unsubscribe = subscribe(ctx.user.id, (event, seq) => {
        if (queue.length >= MAX_QUEUE) queue.shift();
        queue.push({ event, seq });
        wake?.();
      });

      try {
        const afterSeq =
          input.afterId === undefined ? undefined : Number(input.afterId);
        const validAfterSeq = Number.isFinite(afterSeq) ? afterSeq : undefined;
        const replay = getReplay(ctx.user.id, validAfterSeq);
        for (const entry of replay) {
          if (signal?.aborted) return;
          yield { ...entry.event, seq: String(entry.seq) };
        }
        const lastEntry = replay[replay.length - 1];
        const lastReplaySeq =
          lastEntry !== undefined ? lastEntry.seq : (validAfterSeq ?? -1);
        // Drop queued entries already covered by the replay snapshot.
        while (queue.length > 0) {
          const head = queue[0];
          if (head === undefined || (head.seq ?? -1) > lastReplaySeq) break;
          queue.shift();
        }

        let lastSessionCheck = Date.now();
        while (!signal?.aborted) {
          if (queue.length > 0) {
            // Drain path still rechecks sessions on cadence: a revoked
            // session must end the stream even under continuous events.
            if (Date.now() - lastSessionCheck >= SESSION_RECHECK_MS) {
              await assertSessionAlive(ctx);
              lastSessionCheck = Date.now();
            }
            const { event, seq } = queue.shift()!;
            yield seq === null ? event : { ...event, seq: String(seq) };
            continue;
          }

          // Wait for an event or the heartbeat tick — whichever comes
          // first. The wake hook is registered synchronously so the bus
          // handler can cut the sleep short; the timer is cleared on every
          // exit path (no dangling timers on a burst).
          const result = await wait(HEARTBEAT_INTERVAL_MS, signal, (w) => {
            wake = w;
          });
          wake = null;
          if (result === "aborted") break;

          // Idle path: full session recheck, then a heartbeat ONLY if
          // nothing arrived during the wait (a moving stream needs no
          // keepalive).
          await assertSessionAlive(ctx);
          lastSessionCheck = Date.now();
          if (queue.length === 0) {
            yield { type: "heartbeat", at: new Date().toISOString() };
          }
        }
      } finally {
        unsubscribe();
      }
    }),
});

/**
 * Cookie-session liveness, checked on the heartbeat cadence (raz.24
 * behaviour). API-token connections (ctx.session === null) have no revocable
 * session and skip the check. A revoked session ends the stream with a typed
 * UNAUTHORIZED (not a silent completion) so the client's onError can bounce
 * to /login.
 */
async function assertSessionAlive(ctx: { session: Session | null }) {
  if (ctx.session === null) return;
  const [session] = await db
    .select({
      tokenHash: sessions.tokenHash,
      expiresAt: sessions.expiresAt,
    })
    .from(sessions)
    .where(eq(sessions.tokenHash, ctx.session.tokenHash))
    .limit(1);
  const expired =
    session === undefined || session.expiresAt.getTime() <= Date.now();
  if (expired) {
    throw new TRPCError({
      code: "UNAUTHORIZED",
      message: "session revoked",
      cause: new AppError("UNAUTHORIZED", "session revoked"),
    });
  }
}

/**
 * Waits for the earlier of: the timeout, an abort, or a wake (an event
 * arrived). The wake callback is registered synchronously so the event
 * handler can cut the sleep short; the timer is cleared on every exit path
 * (no dangling timers when events arrive in a burst).
 */
function wait(
  ms: number,
  signal: AbortSignal | undefined,
  onWake: (wake: () => void) => void,
): Promise<"timeout" | "wake" | "aborted"> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: "timeout" | "wake" | "aborted") => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve(result);
    };
    const onAbort = () => finish("aborted");
    signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => finish("timeout"), ms);
    onWake(() => finish("wake"));
  });
}
