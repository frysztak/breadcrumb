CREATE TYPE "public"."extraction_path" AS ENUM('jsonld_clean', 'jsonld_ragged', 'reader_text');--> statement-breakpoint
CREATE TABLE "source_images" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source_id" uuid NOT NULL,
	"blob_id" uuid NOT NULL,
	"url" text,
	"position" integer NOT NULL,
	CONSTRAINT "source_images_source_id_position_unique" UNIQUE("source_id","position")
);
--> statement-breakpoint
ALTER TABLE "sources" ADD COLUMN "import_job_id" uuid;--> statement-breakpoint
ALTER TABLE "sources" ADD COLUMN "mapped_data" jsonb;--> statement-breakpoint
ALTER TABLE "import_jobs" ADD COLUMN "extraction_path" "extraction_path";--> statement-breakpoint
ALTER TABLE "source_images" ADD CONSTRAINT "source_images_source_id_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_images" ADD CONSTRAINT "source_images_blob_id_blobs_id_fk" FOREIGN KEY ("blob_id") REFERENCES "public"."blobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sources" ADD CONSTRAINT "sources_import_job_id_import_jobs_id_fk" FOREIGN KEY ("import_job_id") REFERENCES "public"."import_jobs"("id") ON DELETE set null ON UPDATE no action;