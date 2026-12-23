ALTER TYPE "public"."recycle_resource_type" ADD VALUE IF NOT EXISTS 'lead';--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "purge_at" timestamp with time zone;
