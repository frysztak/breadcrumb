import { desc } from "drizzle-orm";
import {
  bigint,
  boolean,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

import { users } from "./auth.js";
import { blobs } from "./blobs.js";
import { importInputKind, importStatus, extractionPath } from "./enums.js";
import { recipes } from "./recipes.js";

export const importJobs = pgTable(
  "import_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Owned by the creator: deleting a user removes their import history.
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    inputKind: importInputKind("input_kind").notNull(),
    // The URL, or the original filename.
    inputRef: text("input_ref"),
    // The pasted body for input_kind='text' captures (capture.fromText,
    // breadcrumb-2dn.1): the input IS the text, so ingest persists it here
    // and the structure step reads it from the row. NULL for url/image/video
    // — those carry their input in input_ref / blob_id.
    readerText: text("reader_text"),
    blobId: uuid("blob_id").references(() => blobs.id),
    status: importStatus("status").notNull().default("queued"),
    // Current/last pipeline step name, rendered verbatim in the inbox.
    step: text("step"),
    attempts: integer("attempts").notNull().default(0),
    // USER-READABLE message, not a stack trace.
    lastError: text("last_error"),
    // set null (not cascade): the inbox history survives recipe deletion.
    recipeId: uuid("recipe_id").references(() => recipes.id, {
      onDelete: "set null",
    }),
    // The capture toggle (DESIGN §3).
    translate: boolean("translate").notNull().default(true),
    // The fetch step's extraction outcome for eval attribution (2dn.2 step
    // 3, 2dn.17). NULL for non-url captures.
    extractionPath: extractionPath("extraction_path"),
    // Set by jobs.dismiss (raz.13): hides a failed/done job from the inbox.
    // NULL means still visible; there is no un-dismiss (the row is kept for
    // history, just filtered out of list()).
    dismissedAt: timestamp("dismissed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    // $onUpdate emits a DB trigger so updated_at tracks state transitions
    // (queued → running → done) for sweeps/retry backoff, not just inserts.
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index("import_jobs_user_created_idx").on(
      table.createdByUserId,
      desc(table.createdAt),
    ),
    index("import_jobs_status_idx").on(table.status),
  ],
);

export const aiUsage = pgTable(
  "ai_usage",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // set null: usage rows are budget/audit records that survive the user.
    // NULL also means system/internal calls not attributable to a user.
    userId: uuid("user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    // Any job identifier as text: import-pipeline steps pass the
    // import_jobs uuid, food_canonicalise passes the graphile-worker job id
    // (a bigint — no FK to import_jobs possible, review finding raz.21 #4).
    jobId: text("job_id"),
    task: text("task").notNull(),
    model: text("model").notNull(),
    promptTokens: integer("prompt_tokens"),
    completionTokens: integer("completion_tokens"),
    costMicros: bigint("cost_micros", { mode: "number" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    // Backs the per-user daily budget query (T7.5).
    index("ai_usage_user_created_idx").on(table.userId, table.createdAt),
    // Backs the per-job trace (audit rows are append-only; the FK was
    // dropped when job_id became generic text — raz.21).
    index("ai_usage_job_id_idx").on(table.jobId),
  ],
);

/**
 * Multi-blob capture jobs (breadcrumb-2dn.10): an image upload of several
 * photos is ONE job (a two-page spread, a cookbook opening — 2dn.9).
 * import_jobs.blob_id stays as the PRIMARY/first blob for back-compat with
 * the single-blob era; this join row exists for every blob, including the
 * first, and is the ordering the vision step (2dn.9) consumes.
 */
export const importJobBlobs = pgTable(
  "import_job_blobs",
  {
    importJobId: uuid("import_job_id")
      .notNull()
      .references(() => importJobs.id, { onDelete: "cascade" }),
    blobId: uuid("blob_id")
      .notNull()
      .references(() => blobs.id),
    // Page order: 0 is the first/primary blob (matches import_jobs.blob_id).
    position: integer("position").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.importJobId, table.position] }),
    index("import_job_blobs_job_idx").on(table.importJobId),
  ],
);

export type ImportJob = typeof importJobs.$inferSelect;
export type NewImportJob = typeof importJobs.$inferInsert;
export type AiUsage = typeof aiUsage.$inferSelect;
export type NewAiUsage = typeof aiUsage.$inferInsert;
