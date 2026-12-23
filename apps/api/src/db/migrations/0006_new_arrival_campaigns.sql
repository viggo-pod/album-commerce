ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "public_first_published_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD COLUMN IF NOT EXISTS "locale" text NOT NULL DEFAULT 'zh-CN';--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD COLUMN IF NOT EXISTS "last_delivered_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD COLUMN IF NOT EXISTS "failure_count" integer NOT NULL DEFAULT 0;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "new_arrival_campaigns" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
  "status" text DEFAULT 'pending_window' NOT NULL,
  "trigger_source" text DEFAULT 'product_publish' NOT NULL,
  "custom_title" text,
  "custom_body" text,
  "window_ends_at" timestamp with time zone NOT NULL,
  "sent_at" timestamp with time zone,
  "target_audience_count" integer DEFAULT 0 NOT NULL,
  "sent_count" integer DEFAULT 0 NOT NULL,
  "failed_count" integer DEFAULT 0 NOT NULL,
  "skipped_cap_count" integer DEFAULT 0 NOT NULL,
  "click_count" integer DEFAULT 0 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "new_arrival_campaigns_status_check" CHECK ("status" IN ('pending_window', 'sending', 'completed', 'cancelled', 'skipped'))
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "new_arrival_campaigns_org_status_idx" ON "new_arrival_campaigns" ("organization_id", "status", "window_ends_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "new_arrival_campaigns_org_created_idx" ON "new_arrival_campaigns" ("organization_id", "created_at");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "new_arrival_campaign_items" (
  "campaign_id" uuid NOT NULL REFERENCES "new_arrival_campaigns"("id") ON DELETE CASCADE,
  "product_id" uuid NOT NULL REFERENCES "products"("id") ON DELETE CASCADE,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "new_arrival_campaign_items_pkey" PRIMARY KEY("campaign_id", "product_id")
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "new_arrival_campaign_items_product_idx" ON "new_arrival_campaign_items" ("product_id");--> statement-breakpoint
ALTER TABLE "push_deliveries" ADD COLUMN IF NOT EXISTS "campaign_id" uuid REFERENCES "new_arrival_campaigns"("id") ON DELETE CASCADE;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "push_deliveries_campaign_subscription_idx" ON "push_deliveries" ("campaign_id", "subscription_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "push_deliveries_subscription_sent_idx" ON "push_deliveries" ("subscription_id", "status", "sent_at");
