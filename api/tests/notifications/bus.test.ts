import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

import * as schema from "../../src/db/schema/index.js";

/**
 * breadcrumb-raz.14 acceptance: the LISTEN/NOTIFY event bus, the SSE stream's
 * lastEventId replay, and the notification inbox.
 *
 * The harness (BEGIN/ROLLBACK per test, pool max 1) explicitly excludes
 * LISTEN/NOTIFY tests — a NOTIFY is delivered only on COMMIT, and the
 * harness rolls back. So, like jobs/index.test.ts, this file boots its own
 * throwaway container, applies migrations, and keeps THREE connections:
 *
 *  - the API's shared pool (what tRPC procedures run on),
 *  - a dedicated bridge client (startListenBridge — the receive side),
 *  - a second, separate pool standing in for the WORKER process (the
 *    publish side). Events travel the real wire: worker pool -> pg_notify ->
 *    bridge client -> in-process fan-out.
 *
 * Acceptance coverage:
 *  - event published from a second connection reaches an API-side subscriber
 *  - notify() inserts the row AND publishes, atomically (rollback -> neither)
 *  - stream reconnect with afterId replays only the missed events, in order
 *  - ring buffer caps at 100 events per user
 *  - the LISTEN connection is not taken from the shared pool
 *  - notifications router: list / unreadCount / markRead / markAllRead
 */

const IMAGE = "tensorchord/vchord-postgres:pg18-v1.1.1";

let container: StartedPostgreSqlContainer;
let db: (typeof import("../../src/db/client.js"))["db"];
let pool: Pool;
/** Second pool — a job-runner-like connection publishing events. */
let workerDb: (typeof import("../../src/db/client.js"))["db"];
let workerPool: Pool;
let bus: typeof import("../../src/notifications/bus.js");
let notify: (typeof import("../../src/domain/notifications/index.js"))["notify"];
let callAs: (typeof import("../harness/caller.js"))["callAs"];
let makeUser: (typeof import("../harness/factories.js"))["makeUser"];
let bridge: Awaited<ReturnType<typeof bus.startListenBridge>>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Polls until `fn` is truthy or `timeoutMs` elapses (jobs test pattern). */
async function waitFor(
  desc: string,
  fn: () => Promise<boolean>,
  timeoutMs = 5_000,
  intervalMs = 25,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await sleep(intervalMs);
  }
  throw new Error(`timed out waiting for: ${desc}`);
}

const jobStatus = (jobId: string, status: string, step: string | null = null) =>
  ({
    type: "job_status",
    jobId,
    status,
    step,
  }) as const;

beforeAll(async () => {
  container = await new PostgreSqlContainer(IMAGE).start();
  process.env.DATABASE_URL = container.getConnectionUri();

  // All src modules snapshot env at import — dynamic import after the URL is
  // set (same pattern as every db/ test).
  ({ db, pool } = await import("../../src/db/client.js"));
  const { runMigrations } = await import("../../src/db/migrate.js");
  bus = await import("../../src/notifications/bus.js");
  ({ notify } = await import("../../src/domain/notifications/index.js"));
  ({ callAs } = await import("../harness/caller.js"));
  ({ makeUser } = await import("../harness/factories.js"));

  await runMigrations();

  // Worker-like publish side: its own pool + drizzle instance.
  workerPool = new Pool({ connectionString: container.getConnectionUri() });
  workerDb = drizzle(workerPool, { schema });

  // API-side receive side: the dedicated LISTEN connection.
  bridge = await bus.startListenBridge();
}, 180_000);

afterAll(async () => {
  await bridge.stop();
  await workerPool.end();
  await pool.end();
  await container.stop();
}, 60_000);

describe("event bus (raz.14)", () => {
  it("delivers an event published from a worker-like connection to an API-side subscriber", async () => {
    const user = await makeUser(db);
    const received: Array<{ event: unknown; seq: number | null }> = [];
    const unsubscribe = bus.subscribe(user.id, (event, seq) => {
      received.push({ event, seq });
    });

    try {
      await bus.publish(
        workerDb,
        user.id,
        jobStatus("job-1", "running", "fetch"),
      );
      await waitFor("job_status event", async () => received.length === 1);

      expect(received[0].event).toEqual(jobStatus("job-1", "running", "fetch"));
      // Non-heartbeat events carry a replay seq.
      expect(received[0].seq).toBe(1);
    } finally {
      unsubscribe();
    }
  });

  it("notify() inserts the row and publishes the event in one transaction", async () => {
    const user = await makeUser(db);
    const received: Array<{ event: unknown }> = [];
    const unsubscribe = bus.subscribe(user.id, (event) => {
      received.push({ event });
    });

    try {
      let row: schema.Notification;
      await db.transaction(async (tx) => {
        row = await notify(tx, user.id, "import_done", { jobId: "job-1" });
      });

      await waitFor("notification event", async () => received.length === 1);
      expect(received[0].event).toMatchObject({
        type: "notification",
        notificationKind: "import_done",
        payload: { jobId: "job-1" },
        id: row!.id,
      });

      // The inbox sees the row.
      const caller = callAs(user, db);
      expect(await caller.notifications.unreadCount()).toBe(1);
    } finally {
      unsubscribe();
    }
  });

  it("notify() inside a rolled-back transaction leaves no row and emits no event", async () => {
    const user = await makeUser(db);
    let received = 0;
    const unsubscribe = bus.subscribe(user.id, () => {
      received += 1;
    });

    try {
      await db
        .transaction(async (tx) => {
          await notify(tx, user.id, "import_failed", { jobId: "job-2" });
          throw new Error("boom — roll back the job output");
        })
        .catch(() => {});

      // LISTEN delivers only on commit; the rollback must not have sent it.
      await sleep(700);
      expect(received).toBe(0);
      const caller = callAs(user, db);
      expect(await caller.notifications.unreadCount()).toBe(0);
    } finally {
      unsubscribe();
    }
  });

  it("stream reconnect with afterId replays only the missed events, in order", async () => {
    const user = await makeUser(db);
    // Seed three events while nobody is subscribed — they land in the ring.
    // Delivery is async (pg_notify -> bridge), so wait until all three are
    // buffered before connecting.
    await bus.publish(workerDb, user.id, jobStatus("job-1", "queued"));
    await bus.publish(
      workerDb,
      user.id,
      jobStatus("job-1", "running", "ingest"),
    );
    await bus.publish(workerDb, user.id, jobStatus("job-1", "needs_review"));
    await waitFor(
      "all three events buffered",
      async () => bus.getReplay(user.id, 0).length === 3,
    );

    // Reconnect having seen seq 1: expect exactly 2 and 3, in order.
    const caller = callAs(user, db);
    const stream = await caller.events.stream({ afterId: "1" });
    const iterator = stream[Symbol.asyncIterator]();
    try {
      const first = await iterator.next();
      expect(first.value).toMatchObject({
        type: "job_status",
        status: "running",
        step: "ingest",
        seq: "2",
      });
      const second = await iterator.next();
      expect(second.value).toMatchObject({
        type: "job_status",
        status: "needs_review",
        seq: "3",
      });

      // Live phase: a new event arrives immediately after replay.
      await bus.publish(
        workerDb,
        user.id,
        jobStatus("job-1", "done", "dedupe"),
      );
      const third = await iterator.next();
      expect(third.value).toMatchObject({
        type: "job_status",
        status: "done",
        step: "dedupe",
        seq: "4",
      });
    } finally {
      await iterator.return?.();
    }
  });

  it("ring buffer caps at 100 events per user", async () => {
    const user = await makeUser(db);
    for (let i = 0; i < 105; i += 1) {
      await bus.publish(workerDb, user.id, jobStatus(`job-${i}`, "queued"));
    }
    // Delivery is async (pg_notify -> bridge): wait until all 105 are
    // buffered before asserting what the cap dropped.
    await waitFor("all 105 events buffered", async () => {
      const last = bus.getReplay(user.id, 0)[99];
      return last?.seq === 105;
    });

    const replay = bus.getReplay(user.id, 0);
    expect(replay).toHaveLength(100);
    // Oldest buffered entry is seq 6 (seqs 1..5 fell off).
    expect(replay[0].seq).toBe(6);
    expect(replay[99].seq).toBe(105);

    // A fresh connection (no afterId) replays nothing.
    expect(bus.getReplay(user.id, undefined)).toHaveLength(0);
  });

  it("the LISTEN connection is not taken from the shared pool", async () => {
    const totalBefore = pool.totalCount;
    const idleBefore = pool.idleCount;

    const secondBridge = await bus.startListenBridge();
    try {
      expect(pool.totalCount).toBe(totalBefore);
      expect(pool.idleCount).toBe(idleBefore);
    } finally {
      await secondBridge.stop();
    }
  });

  it("cursor pagination survives rows sharing a timestamp (one tx)", async () => {
    // Review finding: two notify() calls in ONE transaction share
    // transaction_timestamp() at microsecond precision. A cursor built from
    // the driver's ms-truncated Date would exclude the older row from every
    // page; the full-precision created_at::text cursor must not.
    const user = await makeUser(db);
    const caller = callAs(user, db);
    const ids: string[] = [];
    await db.transaction(async (tx) => {
      ids.push(
        (await notify(tx, user.id, "import_done", { jobId: "job-a" })).id,
      );
      ids.push(
        (await notify(tx, user.id, "import_done", { jobId: "job-b" })).id,
      );
    });

    const p1 = await caller.notifications.list({ limit: 1 });
    expect(p1.items).toHaveLength(1);
    expect(p1.nextCursor).not.toBeNull();
    const p2 = await caller.notifications.list({
      limit: 1,
      cursor: p1.nextCursor!,
    });
    expect(p2.items).toHaveLength(1);
    expect(p2.nextCursor).toBeNull();
    // Both rows appear exactly once across the two pages.
    expect(new Set([p1.items[0].id, p2.items[0].id])).toEqual(new Set(ids));
  });

  it("an oversized notification payload is delivered without payload, not lost", async () => {
    // Review finding: pg_notify caps payloads at 8000 bytes — a larger
    // payload used to raise inside the publisher's transaction (rolling a
    // whole job back). publish() now slims the event; the row keeps the
    // payload and the client refetches by id.
    const user = await makeUser(db);
    const received: Array<{ event: unknown }> = [];
    const unsubscribe = bus.subscribe(user.id, (event) => {
      received.push({ event });
    });

    try {
      const big = {
        jobId: "job-x",
        blobs: new Array(2_000).fill("x".repeat(20)),
      };
      let row!: schema.Notification;
      await db.transaction(async (tx) => {
        row = await notify(tx, user.id, "import_duplicate", big);
      });

      await waitFor("notification event", async () => received.length === 1);
      expect(received[0].event).toMatchObject({
        type: "notification",
        id: row.id,
        notificationKind: "import_duplicate",
      });
      expect(
        (received[0].event as { payload?: unknown }).payload,
      ).toBeUndefined();

      // The row (source of truth) keeps the full payload.
      const [stored] = await db
        .select()
        .from(schema.notifications)
        .where(eq(schema.notifications.id, row.id));
      expect(stored.payload).toEqual(big);
    } finally {
      unsubscribe();
    }
  });

  it("notifications router: list, unreadCount, markRead, markAllRead", async () => {
    const user = await makeUser(db);
    const caller = callAs(user, db);

    const a = await notifyRow(user.id, "import_done", { jobId: "job-a" });
    const b = await notifyRow(user.id, "import_duplicate", {
      jobId: "job-b",
      duplicateOf: "job-a",
    });

    expect(await caller.notifications.unreadCount()).toBe(2);

    // list: newest first, full rows.
    const page = await caller.notifications.list({ unreadOnly: true });
    expect(page.items.map((n) => n.id)).toEqual([b.id, a.id]);
    expect(page.items[0].kind).toBe("import_duplicate");

    // markRead a subset.
    await caller.notifications.markRead({ ids: [a.id] });
    expect(await caller.notifications.unreadCount()).toBe(1);
    expect(
      (await caller.notifications.list({})).items.find((n) => n.id === a.id)
        ?.readAt,
    ).not.toBeNull();

    // markAllRead clears the rest.
    await caller.notifications.markAllRead();
    expect(await caller.notifications.unreadCount()).toBe(0);

    // cursor pagination: limit 1 walks both pages.
    const p1 = await caller.notifications.list({ limit: 1 });
    expect(p1.items).toHaveLength(1);
    expect(p1.nextCursor).not.toBeNull();
    const p2 = await caller.notifications.list({
      limit: 1,
      cursor: p1.nextCursor!,
    });
    expect(p2.items).toHaveLength(1);
    expect(p2.items[0].id).not.toBe(p1.items[0].id);
    expect(p2.nextCursor).toBeNull();

    async function notifyRow(
      userId: string,
      kind: "import_done" | "import_duplicate",
      payload: unknown,
    ) {
      let row!: schema.Notification;
      await db.transaction(async (tx) => {
        row = await notify(tx, userId, kind, payload);
      });
      return row;
    }
  });
});
