CREATE TABLE "blob_derivatives" (
	"source_blob_id" uuid NOT NULL,
	"purpose" text NOT NULL,
	"blob_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "blob_derivatives_source_blob_id_purpose_pk" PRIMARY KEY("source_blob_id","purpose")
);
--> statement-breakpoint
ALTER TABLE "blob_derivatives" ADD CONSTRAINT "blob_derivatives_source_blob_id_blobs_id_fk" FOREIGN KEY ("source_blob_id") REFERENCES "public"."blobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "blob_derivatives" ADD CONSTRAINT "blob_derivatives_blob_id_blobs_id_fk" FOREIGN KEY ("blob_id") REFERENCES "public"."blobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "blob_derivatives_blob_idx" ON "blob_derivatives" USING btree ("blob_id");