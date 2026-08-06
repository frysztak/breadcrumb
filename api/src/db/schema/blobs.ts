import { bigint, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

export const blobs = pgTable("blobs", {
  id: uuid("id").primaryKey().defaultRandom(),
  // Content-addressed: same sha256 => same row => free storage dedupe (T4
  // note).
  sha256: text("sha256").notNull().unique(),
  size: bigint("size", { mode: "number" }).notNull(),
  mime: text("mime").notNull(),
  backendKey: text("backend_key").notNull(),
  thumbKey: text("thumb_key"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export type Blob = typeof blobs.$inferSelect;
export type NewBlob = typeof blobs.$inferInsert;
