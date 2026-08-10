import { z } from "zod";

import type { DbTx } from "../../db/client.js";
import { notifications, type Notification } from "../../db/schema/index.js";
import { publish } from "../../notifications/bus.js";

/**
 * Notification domain (breadcrumb-raz.14). notify() is the ONE way to create
 * a notification: it inserts the row AND publishes the event in the same
 * transaction, so the LISTEN bridge (and the web app's live badge) sees the
 * notification at the exact moment its work commits — never before, and
 * never at all if the surrounding job rolls back.
 *
 * Notification kinds Foundation/Phase 1 emit. The table column is free text;
 * this union keeps callers honest and gives the event schema a closed set.
 * More kinds land with their features (e.g. 'import_duplicate' payload
 * carries the duplicate job ids the review screen resolves).
 *
 * PAYLOAD CONTRACT (raz.25): payloads that the client renders are a
 * UserMessage ({ key, params?, text? } from errors.ts) — stable key +
 * params, never prose — plus any kind-specific structured data. The client
 * translates key; text is the log/fallback field.
 */
export const notificationKinds = [
  "import_done",
  "import_failed",
  "import_duplicate",
] as const;
export type NotificationKind = (typeof notificationKinds)[number];

export const notificationKindSchema = z.enum(notificationKinds);

/**
 * Inserts the notification row and publishes the event on the same
 * transaction (pass the caller's tx — the worker's job transaction, so the
 * notification commits atomically with the job output that triggered it).
 * Returns the inserted row.
 */
export async function notify(
  tx: DbTx,
  userId: string,
  kind: NotificationKind,
  payload: unknown,
): Promise<Notification> {
  const [row] = await tx
    .insert(notifications)
    .values({ userId, kind, payload })
    .returning();
  if (row === undefined) throw new Error("notify: insert returned no row");

  await publish(tx, userId, {
    type: "notification",
    id: row.id,
    notificationKind: kind,
    payload,
    at: row.createdAt.toISOString(),
  });
  return row;
}
