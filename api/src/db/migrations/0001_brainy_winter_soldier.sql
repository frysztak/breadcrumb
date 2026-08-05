CREATE TYPE "public"."alias_source" AS ENUM('llm', 'user', 'merge');--> statement-breakpoint
CREATE TYPE "public"."food_data_state" AS ENUM('complete', 'partial', 'missing');--> statement-breakpoint
CREATE TYPE "public"."measure_kind" AS ENUM('package', 'piece');--> statement-breakpoint
CREATE TYPE "public"."scaling_class" AS ENUM('bulk', 'seasoning');--> statement-breakpoint
CREATE TYPE "public"."unit_kind" AS ENUM('mass', 'volume', 'count');--> statement-breakpoint
CREATE TABLE "food_aliases" (
	"food_id" uuid NOT NULL,
	"name" "citext" NOT NULL,
	"source" "alias_source" NOT NULL,
	CONSTRAINT "food_aliases_food_id_name_pk" PRIMARY KEY("food_id","name")
);
--> statement-breakpoint
CREATE TABLE "food_measures" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"food_id" uuid NOT NULL,
	"kind" "measure_kind" NOT NULL,
	"label" text NOT NULL,
	"grams" numeric NOT NULL,
	"source" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "food_nutrition" (
	"food_id" uuid NOT NULL,
	"source" text NOT NULL,
	"per_100" numeric DEFAULT '100' NOT NULL,
	"kcal" numeric,
	"fat" numeric,
	"saturates" numeric,
	"carbs" numeric,
	"sugars" numeric,
	"fibre" numeric,
	"protein" numeric,
	"salt" numeric,
	"fetched_at" timestamp with time zone,
	CONSTRAINT "food_nutrition_food_id_source_pk" PRIMARY KEY("food_id","source")
);
--> statement-breakpoint
CREATE TABLE "foods" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"canonical_key" "citext" NOT NULL,
	"language" text NOT NULL,
	"display_name" text NOT NULL,
	"scaling_class" "scaling_class" DEFAULT 'bulk' NOT NULL,
	"data_state" "food_data_state" DEFAULT 'missing' NOT NULL,
	"embedding" halfvec(1024),
	"created_at" timestamp with time zone DEFAULT now(),
	CONSTRAINT "foods_canonical_key_language_unique" UNIQUE("canonical_key","language")
);
--> statement-breakpoint
CREATE TABLE "units" (
	"code" text PRIMARY KEY NOT NULL,
	"language" text NOT NULL,
	"kind" "unit_kind" NOT NULL,
	"to_base" numeric NOT NULL,
	"display_name" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "food_aliases" ADD CONSTRAINT "food_aliases_food_id_foods_id_fk" FOREIGN KEY ("food_id") REFERENCES "public"."foods"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "food_measures" ADD CONSTRAINT "food_measures_food_id_foods_id_fk" FOREIGN KEY ("food_id") REFERENCES "public"."foods"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "food_nutrition" ADD CONSTRAINT "food_nutrition_food_id_foods_id_fk" FOREIGN KEY ("food_id") REFERENCES "public"."foods"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "food_aliases_name_trgm_idx" ON "food_aliases" USING gin ("name" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "foods_canonical_key_trgm_idx" ON "foods" USING gin ("canonical_key" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "foods_display_name_trgm_idx" ON "foods" USING gin ("display_name" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "foods_embedding_vchordrq_idx" ON "foods" USING vchordrq ("embedding" halfvec_cosine_ops) WITH (options='residual_quantization = true');