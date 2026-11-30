ALTER TABLE "core"."students" ADD COLUMN "branch_id" uuid NOT NULL;--> statement-breakpoint
CREATE INDEX "students_branch_idx" ON "core"."students" ("branch_id");--> statement-breakpoint
ALTER TABLE "core"."students" ADD CONSTRAINT "students_branch_id_branches_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "core"."branches"("id");