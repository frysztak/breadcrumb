ALTER TABLE "ingredient_lines" ADD COLUMN "section" text;--> statement-breakpoint
ALTER TABLE "steps" ADD COLUMN "section" text;--> statement-breakpoint
ALTER TABLE "ingredient_lines" ADD CONSTRAINT "ingredient_lines_section_length_check" CHECK (char_length("ingredient_lines"."section") <= 200);--> statement-breakpoint
ALTER TABLE "steps" ADD CONSTRAINT "steps_section_length_check" CHECK (char_length("steps"."section") <= 200);