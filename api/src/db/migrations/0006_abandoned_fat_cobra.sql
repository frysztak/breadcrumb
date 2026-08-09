CREATE TABLE "food_redirects" (
	"food_id" uuid PRIMARY KEY NOT NULL,
	"merged_into" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ai_usage" DROP CONSTRAINT "ai_usage_job_id_import_jobs_id_fk";
--> statement-breakpoint
ALTER TABLE "foods" ALTER COLUMN "created_at" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_usage" ALTER COLUMN "job_id" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "food_redirects" ADD CONSTRAINT "food_redirects_merged_into_foods_id_fk" FOREIGN KEY ("merged_into") REFERENCES "public"."foods"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "food_redirects_merged_into_idx" ON "food_redirects" USING btree ("merged_into");--> statement-breakpoint
CREATE INDEX "ai_usage_job_id_idx" ON "ai_usage" USING btree ("job_id");