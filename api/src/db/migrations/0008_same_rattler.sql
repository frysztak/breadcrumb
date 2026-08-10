DROP INDEX "tags_normalised_name_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "tags_normalised_name_unique" ON "tags" USING btree ("normalised_name");