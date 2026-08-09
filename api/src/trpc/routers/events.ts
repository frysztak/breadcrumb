import { eq } from "drizzle-orm";
import { TRPCError } from "@trpc/server";

import { db } from "../../db/client.js";
import { sessions } from "../../db/schema/index.js";
import { AppError } from "../../errors.js";
import { protectedProcedure, t } from "../init.js";

/**
 * Events emitted on the live SSE stream (breadcrumb-raz.24 plumbing proof;
 * the real LISTEN/NOTIFY bridge and the job_status/notification emitters land
 * with breadcrumb-raz.14). The union is the client contract — the web app
 * switches on `event.type`, so adding a variant here is additive.
 */
export type BreadcrumbEvent =
  | { type: "heartbeat"; at: string }
  | { type: "job_status"; jobId: string; status: string }
  | { type: "notification"; id: string; at: string };

const HEARTBEAT_INTERVAL_MS = 15_000;
/** Cookie sessions are re-validated on every heartbeat so a revoked session
 * (logout in another tab, changePassword's revokeAllForUser, the daily
 * cleanupExpiredSessions sweep) ends the stream instead of keeping a
 * de-authorized connection alive indefinitely. */
const SESSION_RECHECK_MS = HEARTBEAT_INTERVAL_MS;

const sleep = (ms: number, signal: AbortSignal | undefined) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });

export const eventsRouter = t.router({
  /**
   * Live event stream over SSE. Auth-guarded so the connection requires a
   * session cookie — proves cookies travel on EventSource (same-origin via
   * the dev proxy) and that the protectedProcedure context works in a
   * long-lived connection. Emits a heartbeat while connected; browsers
   * reconnect the EventSource automatically after a server restart, and the
   * subscription resumes from the last event id.
   *
   * The guard runs once at connect time (tRPC resolves the procedure before
   * the generator body starts), so the loop re-validates the cookie session
   * on every heartbeat — a revoked session closes the stream and the client
   * bounces to /login instead of receiving events post-revocation.
   */
  stream: protectedProcedure.subscription(async function* ({
    ctx,
    signal,
  }): AsyncGenerator<BreadcrumbEvent> {
    while (!signal?.aborted) {
      // API-token connections (ctx.session === null) have no revocable
      // session; cookie sessions must still exist and be unexpired. A
      // revoked session ends the stream with a typed UNAUTHORIZED (not a
      // silent completion) so the client's onError can bounce to /login.
      if (ctx.session) {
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
      yield { type: "heartbeat", at: new Date().toISOString() };
      await sleep(SESSION_RECHECK_MS, signal);
    }
  }),
});
