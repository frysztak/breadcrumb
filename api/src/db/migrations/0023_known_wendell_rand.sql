ALTER TABLE "blob_derivatives" ADD COLUMN "variant" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "blob_derivatives" DROP CONSTRAINT "blob_derivatives_source_blob_id_purpose_pk";--> statement-breakpoint
ALTER TABLE "blob_derivatives" ADD CONSTRAINT "blob_derivatives_source_blob_id_purpose_variant_pk" PRIMARY KEY("source_blob_id","purpose","variant");