import {
  bigint,
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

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

/**
 * Deterministic derived blobs (breadcrumb-2dn.9): prepared/downscaled images
 * produced from a source blob, keyed by (source, purpose). The derivative is
 * a pure function of the source bytes (prep params are constants), so the
 * content-addressed store dedupes it across jobs and users; the row here
 * makes a RETRY skip the re-encode entirely instead of re-deriving the same
 * bytes. Cascade: the mapping dies with its source blob; the derivative blob
 * row itself is content-addressed and shared, so it must survive.
 */
export const blobDerivatives = pgTable(
  "blob_derivatives",
  {
    sourceBlobId: uuid("source_blob_id")
      .notNull()
      .references(() => blobs.id, { onDelete: "cascade" }),
    // Stable purpose tag, e.g. "vision-prep" (1600px JPEG q85 for the
    // vision model) or "page-crop" (a detected dish photo). Never prose — it
    // is a lookup key.
    purpose: text("purpose").notNull(),
    // Most derivatives have one value per source/purpose and use the empty
    // default. Page crops need several stable slots for one source page (one
    // slot per page/region), while keeping purpose itself queryable.
    variant: text("variant").notNull().default(""),
    blobId: uuid("blob_id")
      .notNull()
      .references(() => blobs.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.sourceBlobId, table.purpose, table.variant] }),
    index("blob_derivatives_blob_idx").on(table.blobId),
  ],
);

export type BlobDerivative = typeof blobDerivatives.$inferSelect;
export type NewBlobDerivative = typeof blobDerivatives.$inferInsert;
