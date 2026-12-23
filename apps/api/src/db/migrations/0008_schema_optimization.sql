DROP TABLE IF EXISTS "social_recovery_bindings" CASCADE;--> statement-breakpoint
DROP TABLE IF EXISTS "social_relations" CASCADE;--> statement-breakpoint
DROP TABLE IF EXISTS "social_shares" CASCADE;--> statement-breakpoint
ALTER TABLE "organizations" DROP COLUMN IF EXISTS "recovery_until";--> statement-breakpoint
ALTER TABLE "organizations" DROP COLUMN IF EXISTS "max_upload_files";--> statement-breakpoint
ALTER TABLE "organizations" DROP COLUMN IF EXISTS "max_media_files";--> statement-breakpoint
ALTER TABLE "organizations" DROP COLUMN IF EXISTS "reserved_media_count";--> statement-breakpoint
ALTER TABLE "organizations" DROP COLUMN IF EXISTS "storage_version";--> statement-breakpoint
DO $$ BEGIN
  CREATE TYPE "public"."batch_job_status" AS ENUM('preview', 'applied', 'rolled_back', 'processing', 'queued', 'running', 'completed', 'failed');
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
ALTER TABLE "batch_jobs" ALTER COLUMN "status" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "batch_jobs" ALTER COLUMN "status" TYPE "public"."batch_job_status" USING "status"::"public"."batch_job_status";--> statement-breakpoint
ALTER TABLE "batch_jobs" ALTER COLUMN "status" SET DEFAULT 'preview';--> statement-breakpoint
DO $$ BEGIN
  CREATE TYPE "public"."new_arrival_campaign_status" AS ENUM('pending_window', 'sending', 'completed', 'cancelled', 'skipped');
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
ALTER TABLE "new_arrival_campaigns" DROP CONSTRAINT IF EXISTS "new_arrival_campaigns_status_check";--> statement-breakpoint
ALTER TABLE "new_arrival_campaigns" ALTER COLUMN "status" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "new_arrival_campaigns" ALTER COLUMN "status" TYPE "public"."new_arrival_campaign_status" USING "status"::"public"."new_arrival_campaign_status";--> statement-breakpoint
ALTER TABLE "new_arrival_campaigns" ALTER COLUMN "status" SET DEFAULT 'pending_window';--> statement-breakpoint
ALTER TABLE "album_items" DROP CONSTRAINT IF EXISTS "album_items_media_id_media_id_fk";--> statement-breakpoint
ALTER TABLE "album_items" DROP CONSTRAINT IF EXISTS "album_items_product_id_products_id_fk";--> statement-breakpoint
ALTER TABLE "album_items" ADD CONSTRAINT "album_items_media_id_media_id_fk" FOREIGN KEY ("media_id") REFERENCES "public"."media"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "album_items" ADD CONSTRAINT "album_items_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN IF NOT EXISTS "organization_id" uuid;--> statement-breakpoint
UPDATE "comments" AS c
SET "organization_id" = a."organization_id"
FROM "albums" AS a
WHERE c."organization_id" IS NULL
  AND c."target_type" = 'album'
  AND c."target_id" = a."id";--> statement-breakpoint
UPDATE "comments" AS c
SET "organization_id" = p."organization_id"
FROM "products" AS p
WHERE c."organization_id" IS NULL
  AND c."target_type" = 'product'
  AND c."target_id" = p."id";--> statement-breakpoint
DELETE FROM "comments" WHERE "organization_id" IS NULL;--> statement-breakpoint
ALTER TABLE "comments" ALTER COLUMN "organization_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "comments" DROP CONSTRAINT IF EXISTS "comments_organization_id_organizations_id_fk";--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
DROP INDEX IF EXISTS "store_settings_organization_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "push_deliveries_campaign_subscription_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "analytics_events_organization_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "audit_logs_organization_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "album_items_product_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "entity_taxonomies_taxonomy_idx";--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "album_items_product_idx" ON "album_items" USING btree ("product_id","album_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "entity_taxonomies_taxonomy_idx" ON "entity_taxonomies" USING btree ("entity_type","taxonomy_id","entity_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "products_public_arrivals_idx" ON "products" USING btree ("organization_id","public_first_published_at") WHERE "products"."deleted_at" IS NULL AND "products"."status" = 'published';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "reactions_target_reaction_idx" ON "reactions" USING btree ("target_type","target_id","reaction_type");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "comments_target_status_created_idx" ON "comments" USING btree ("target_type","target_id","status","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "comments_org_status_created_idx" ON "comments" USING btree ("organization_id","status","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "coupons_org_created_idx" ON "coupons" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "analytics_events_org_created_type_idx" ON "analytics_events" USING btree ("organization_id","created_at","event_type");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "audit_logs_org_created_idx" ON "audit_logs" USING btree ("organization_id","created_at");
