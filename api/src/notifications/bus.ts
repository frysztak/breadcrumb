import { sql } from "drizzle-orm";
import { Client } from "pg";
import { z } from "zod";

import { config } from "../config.js";
import type { Db, DbTx } from "../db/client.js";
import { logger } from "../logger.js";

/**
 * Live event bus (breadcrumb-raz.14, TECH_DESIGN T5 "Live updates").
 *
 * Two halves:
 *
 *  - publish() sends an event for a user over Postgres LISTEN/NOTIFY. API
 *    handlers and the in-process job runner publish through it —
 *    pg_notify('breadcrumb_events', ...) as plain SQL on whatever executor
 *    the caller already has open (a job's transaction, so the event commits
 *    atomically with the work that produced it).
 *  - startListenBridge() is the API process's RECEIVE side: ONE dedicated
 *    connection (never from the shared pool) LISTENs on the channel and
 *    fans each event out to the in-process subscribers for its user. The
 *    dedicated connection preserves commit-ordered delivery; a direct
 *    EventEmitter call from a transaction could notify clients before the
 *    transaction commits. A pooled connection cannot LISTEN (it would be
 *    checked back in and the subscription would die with it). The bridge
 *    reconnects (with backoff) if the connection drops, so a Postgres restart
 *    or proxy idle-timeout does not silently kill live delivery.
 *
 * Delivery is always exactly-once-per-commit from the job runner's point of
 * view: pg_notify delivers only when the publishing transaction commits, so
 * a rolled-back job emits nothing. The API fan-out is the only delivery
 * path — publish() never emits locally, so a publisher cannot double-deliver
 * through both a local emitter and the LISTEN connection.
 *
 * Events also land in a per-user ring buffer (last 100) so a reconnecting
 * client can pass the id of its last seen event and get everything after it
 * replayed (the Last-Event-ID contract; tRPC v11 has no native SSE id
 * support, so the seq rides inside the event payload — see
 * routers/events.ts).
 *
 * SCOPING NOTE (review finding): the ring buffer and seq are PER-PROCESS —
 * nextSeq starts at 1 in each API instance. Replay is therefore correct for
 * the current single-instance deployment (one api container) and across
 * short client disconnects, but NOT across an API restart or with multiple
 * replicas (a reconnect after either could hit an empty or differently
 * numbered ring). Multi-instance would need a durable per-user seq source
 * (e.g. a last_seq column updated on publish); revisit with that work.
 */

/** NOTIFY channel name. A code constant, so interpolating it into LISTEN is
 * injection-safe (LISTEN takes no bind parameters). */
export const EVENT_CHANNEL = "breadcrumb_events";

/**
 * The event union that travels on the wire. Discriminated on `type` — the
 * client contract raz.24 shipped (the web app switches on event.type), so
 * the issue text's `kind` naming is superseded. Adding a variant here is
 * additive: unknown types are ignored by the web hook's switch.
 */
export const breadcrumbEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("heartbeat"),
    at: z.string(),
  }),
  z.object({
    type: z.literal("job_status"),
    jobId: z.string(),
    status: z.string(),
    /** Stable step identifier from the import_jobs union (raz.13); the UI
     * maps it to a translated label. Null when the job has no step yet. */
    step: z.string().nullable(),
  }),
  z.object({
    type: z.literal("notification"),
    /** The notifications row id — clients fetch the full row by it. */
    id: z.string(),
    notificationKind: z.string(),
    /** Present unless it exceeded the NOTIFY payload cap (see publish):
     * the row is the source of truth either way. */
    payload: z.unknown().optional(),
    at: z.string(),
  }),
]);
export type BreadcrumbEvent = z.infer<typeof breadcrumbEventSchema>;

/** The pg_notify payload: userId is the routing key, event the body. */
const wireSchema = z.object({
  userId: z.string(),
  event: breadcrumbEventSchema,
});

// ---------------------------------------------------------------------------
// In-process fan-out, keyed by userId (the API process's subscriber registry)
// ---------------------------------------------------------------------------

type Subscriber = (event: BreadcrumbEvent, seq: number | null) => void;

const subscribers = new Map<string, Set<Subscriber>>();

/**
 * Registers a handler for one user's events. Returns an unsubscribe fn that
 * is idempotent AND identity-safe: a second call (or a stale closure firing
 * after another subscriber took the same user's map entry) only removes its
 * own handler — it never deletes a map entry that belongs to a different
 * Set (review finding).
 */
export function subscribe(userId: string, handler: Subscriber): () => void {
  let set = subscribers.get(userId);
  if (set === undefined) {
    set = new Set();
    subscribers.set(userId, set);
  }
  set.add(handler);
  return () => {
    set!.delete(handler);
    if (set!.size === 0 && subscribers.get(userId) === set) {
      subscribers.delete(userId);
    }
  };
}

// ---------------------------------------------------------------------------
// Ring buffer: last 100 events per user, for reconnect replay
// ---------------------------------------------------------------------------

const RING_CAPACITY = 100;
/** Eviction ceiling: rings are per-user and only useful for RECENT
 * connections, so cap total users and drop the least-recently-touched when
 * exceeded — otherwise every user that ever received an event leaks up to
 * 100 event objects for the life of the process (review finding). */
const RING_MAX_USERS = 5_000;

export interface RingEntry {
  /** Per-user monotonic sequence number — the reconnect id. */
  seq: number;
  event: BreadcrumbEvent;
}

interface UserRing {
  nextSeq: number;
  entries: RingEntry[];
  /** Monotonic clock of the last emit/replay touch, for LRU eviction. */
  lastTouched: number;
}

const rings = new Map<string, UserRing>();

function touchRing(userId: string): UserRing | undefined {
  const ring = rings.get(userId);
  if (ring === undefined) return undefined;
  ring.lastTouched = Date.now();
  return ring;
}

/** Events with seq > afterSeq, oldest first, capped at the last 100. No
 * afterSeq (fresh connection) returns nothing — replay is only for
 * reconnects that supply a last-seen id. */
export function getReplay(
  userId: string,
  afterSeq: number | undefined,
): RingEntry[] {
  if (afterSeq === undefined) return [];
  const ring = touchRing(userId);
  if (ring === undefined) return [];
  const from = ring.entries.findIndex((e) => e.seq > afterSeq);
  return from === -1 ? [] : ring.entries.slice(from);
}

/** Drop the least-recently-touched ring while over the user ceiling. Runs
 * only when at the cap, so the O(n) scan is bounded and rare. */
function evictIfOverflow(): void {
  if (rings.size <= RING_MAX_USERS) return;
  let oldestUser: string | null = null;
  let oldestAt = Infinity;
  for (const [userId, ring] of rings) {
    if (ring.lastTouched < oldestAt) {
      oldestAt = ring.lastTouched;
      oldestUser = userId;
    }
  }
  if (oldestUser !== null) rings.delete(oldestUser);
}

/** Fan an event out to local subscribers, buffering it for replay first.
 * Heartbeats are not buffered (they are stream keepalives, not domain
 * events; a reconnect does not need to be told about missed pings). */
function emitLocal(userId: string, event: BreadcrumbEvent): void {
  let seq: number | null = null;
  if (event.type !== "heartbeat") {
    let ring = rings.get(userId);
    if (ring === undefined) {
      ring = { nextSeq: 1, entries: [], lastTouched: Date.now() };
      rings.set(userId, ring);
    }
    ring.lastTouched = Date.now();
    const entry = { seq: ring.nextSeq++, event };
    ring.entries.push(entry);
    if (ring.entries.length > RING_CAPACITY) ring.entries.shift();
    seq = entry.seq;
    evictIfOverflow();
  }
  const set = subscribers.get(userId);
  if (set !== undefined) {
    for (const handler of [...set]) handler(event, seq);
  }
}

// ---------------------------------------------------------------------------
// publish + the API's LISTEN bridge
// ---------------------------------------------------------------------------

/**
 * Postgres caps a NOTIFY payload at 8000 bytes. Events are small by design,
 * but a notification payload is caller-supplied jsonb and could exceed it —
 * and pg_notify raising inside the job runner's transaction would roll the
 * WHOLE JOB back (review finding). Publish therefore drops the payload from
 * the event when it would overflow (the row keeps it; clients refetch by
 * id — see the schema comment). The remaining wire envelope is ~300 bytes
 * max, so this cannot fail. Headroom below the hard cap so the channel name
 * and JSON quoting never push a borderline payload over.
 */
const MAX_NOTIFY_BYTES = 7_000;

/**
 * Sends one event for a user. The executor is the caller's db handle or
 * open transaction — publishing on a tx means the event is delivered exactly
 * when that transaction commits (and never if it rolls back), which is the
 * atomicity the job runner's chain() needs (raz.13). The API process receives
 * it via its LISTEN bridge and fans out to subscribers.
 */
export async function publish(
  executor: Db | DbTx,
  userId: string,
  event: BreadcrumbEvent,
): Promise<void> {
  let wire = wireSchema.parse({ userId, event });
  let json = JSON.stringify(wire);

  if (
    json.length > MAX_NOTIFY_BYTES &&
    event.type === "notification" &&
    event.payload !== undefined
  ) {
    logger.warn(
      {
        userId,
        notificationKind: event.notificationKind,
        bytes: json.length,
      },
      "notification payload exceeds NOTIFY cap; event sent without payload (row keeps it)",
    );
    wire = wireSchema.parse({
      userId,
      event: { ...event, payload: undefined },
    });
    json = JSON.stringify(wire);
  }

  // Only reachable for a non-notification event that somehow grew past the
  // cap (impossible today — job_status/heartbeat are fixed-size). Fail
  // loudly with a readable error instead of a raw pg error inside the
  // caller's transaction.
  if (json.length > MAX_NOTIFY_BYTES) {
    throw new Error("event payload exceeds NOTIFY payload cap");
  }

  await executor.execute(
    sql`SELECT pg_notify(${EVENT_CHANNEL}, ${json}::text)`,
  );
}

export interface EventBridge {
  stop: () => Promise<void>;
}

/**
 * Starts the API process's receive side: a dedicated Client (NOT from the
 * shared pool) that LISTENs on the channel and fans notifications out to
 * subscribers. Resolves once connected and listening.
 *
 * The bridge SELF-HEALS: any connection loss (Postgres restart, proxy
 * idle-timeout) triggers a reconnect with exponential backoff (500ms ->
 * 30s, reset on success) — otherwise a dead LISTEN connection would leave
 * every SSE stream silently starved of events with no external signal
 * (review finding). stop() is idempotent and cancels pending reconnects.
 */
export async function startListenBridge(): Promise<EventBridge> {
  let stopped = false;
  let client: Client | undefined;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let backoffMs = 500;
  // One connect at a time: a dropped connection fires both 'error' and
  // 'end', each scheduling a reconnect — without this guard two concurrent
  // Clients could both LISTEN and double-deliver every event.
  let connecting = false;

  const scheduleReconnect = (reason: string) => {
    if (stopped) return;
    if (reconnectTimer !== undefined) clearTimeout(reconnectTimer);
    logger.error(
      { reason, backoffMs },
      "event bridge connection lost; reconnecting",
    );
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined;
      void connect();
    }, backoffMs);
    backoffMs = Math.min(backoffMs * 2, 30_000);
  };

  const connect = async (): Promise<void> => {
    if (stopped || connecting) return;
    connecting = true;
    const next = new Client({ connectionString: config.DATABASE_URL });
    client = next;

    next.on("notification", (msg) => {
      if (msg.channel !== EVENT_CHANNEL || msg.payload === undefined) return;
      let wire: z.infer<typeof wireSchema>;
      try {
        wire = wireSchema.parse(JSON.parse(msg.payload));
      } catch (err) {
        logger.error(
          { err, payload: msg.payload },
          "invalid event on breadcrumb_events channel",
        );
        return;
      }
      emitLocal(wire.userId, wire.event);
    });

    // Without a handler, an 'error' event on the client would throw uncaught
    // and kill the API. With one, the connection loss path is: 'error' fires
    // (logged), then 'end' — scheduleReconnect guards against the double.
    next.on("error", (err) => {
      logger.error({ err }, "event bridge connection error");
      scheduleReconnect("error");
    });
    next.on("end", () => {
      // Fires after a socket drop AND after stop()'s client.end(). Only the
      // former should reconnect.
      if (!stopped) scheduleReconnect("end");
    });

    try {
      await next.connect();
      await next.query(`LISTEN ${EVENT_CHANNEL}`);
      backoffMs = 500;
      logger.info("event bridge listening on " + EVENT_CHANNEL);
    } catch (err) {
      logger.error({ err }, "event bridge connect failed");
      // The failed client's own 'end' may already have scheduled a
      // reconnect; end() it (guard: don't let its handlers double-schedule
      // while we're about to).
      next.removeAllListeners("end");
      await next.end().catch(() => {});
      scheduleReconnect("connect-failed");
    } finally {
      connecting = false;
    }
  };

  // First connect happens here (boot): a DB that just served migrations is
  // up, so a failure is a transient blip — retry with backoff rather than
  // crash the API.
  await connect();

  return {
    stop: async () => {
      if (stopped) return;
      stopped = true;
      if (reconnectTimer !== undefined) clearTimeout(reconnectTimer);
      await client?.end().catch(() => {});
    },
  };
}
