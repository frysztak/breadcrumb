CREATE TABLE "import_job_blobs" (
	"import_job_id" uuid NOT NULL,
	"blob_id" uuid NOT NULL,
	"position" integer NOT NULL,
	CONSTRAINT "import_job_blobs_import_job_id_position_pk" PRIMARY KEY("import_job_id","position")
);
--> statement-breakpoint
ALTER TABLE "import_job_blobs" ADD CONSTRAINT "import_job_blobs_import_job_id_import_jobs_id_fk" FOREIGN KEY ("import_job_id") REFERENCES "public"."import_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_job_blobs" ADD CONSTRAINT "import_job_blobs_blob_id_blobs_id_fk" FOREIGN KEY ("blob_id") REFERENCES "public"."blobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "import_job_blobs_job_idx" ON "import_job_blobs" USING btree ("import_job_id");