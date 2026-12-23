ALTER TABLE "albums" DROP COLUMN IF EXISTS "seo_title";--> statement-breakpoint
ALTER TABLE "albums" DROP COLUMN IF EXISTS "seo_description";--> statement-breakpoint
ALTER TABLE "media" DROP COLUMN IF EXISTS "purge_at";--> statement-breakpoint
ALTER TABLE "albums" DROP COLUMN IF EXISTS "purge_at";--> statement-breakpoint
ALTER TABLE "products" DROP COLUMN IF EXISTS "purge_at";--> statement-breakpoint
ALTER TABLE "leads" DROP COLUMN IF EXISTS "purge_at";
