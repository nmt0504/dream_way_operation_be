ALTER TABLE "core"."sessions" DROP CONSTRAINT "sessions_schedule_id_starts_at_key";--> statement-breakpoint
ALTER TABLE "core"."sessions" ADD COLUMN "is_manual" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "core"."sessions" ADD COLUMN "occurrence_date" date;--> statement-breakpoint
ALTER TABLE "core"."sessions" ADD CONSTRAINT "sessions_schedule_occurrence_key" UNIQUE("schedule_id","occurrence_date");