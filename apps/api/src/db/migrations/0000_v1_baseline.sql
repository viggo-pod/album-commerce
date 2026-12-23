CREATE TYPE "public"."album_item_type" AS ENUM('media', 'product');--> statement-breakpoint
CREATE TYPE "public"."album_status" AS ENUM('draft', 'published', 'archived');--> statement-breakpoint
CREATE TYPE "public"."album_visibility" AS ENUM('public', 'private', 'password_later');--> statement-breakpoint
CREATE TYPE "public"."product_availability" AS ENUM('available', 'limited', 'out_of_stock', 'contact_for_price');--> statement-breakpoint
CREATE TYPE "public"."batch_job_type" AS ENUM('catalog_import', 'price_change', 'catalog_sync');--> statement-breakpoint
CREATE TYPE "public"."comment_status" AS ENUM('pending', 'approved', 'hidden', 'deleted');--> statement-breakpoint
CREATE TYPE "public"."content_translation_resource" AS ENUM('album', 'product');--> statement-breakpoint
CREATE TYPE "public"."content_translation_source" AS ENUM('machine', 'manual');--> statement-breakpoint
CREATE TYPE "public"."coupon_discount_type" AS ENUM('fixed', 'percentage');--> statement-breakpoint
CREATE TYPE "public"."device_platform" AS ENUM('browser', 'electron', 'ios', 'unknown');--> statement-breakpoint
CREATE TYPE "public"."lead_status" AS ENUM('new', 'contacted', 'closed');--> statement-breakpoint
CREATE TYPE "public"."media_kind" AS ENUM('image', 'video');--> statement-breakpoint
CREATE TYPE "public"."media_publication_status" AS ENUM('draft', 'published');--> statement-breakpoint
CREATE TYPE "public"."membership_plan" AS ENUM('free', 'team', 'business');--> statement-breakpoint
CREATE TYPE "public"."order_payment_method" AS ENUM('stripe', 'cash');--> statement-breakpoint
CREATE TYPE "public"."order_payment_status" AS ENUM('unpaid', 'pending', 'paid', 'failed');--> statement-breakpoint
CREATE TYPE "public"."order_status" AS ENUM('submitted', 'accepted', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."organization_lifecycle_status" AS ENUM('active', 'grace', 'frozen');--> statement-breakpoint
CREATE TYPE "public"."organization_role" AS ENUM('owner', 'admin', 'editor', 'sales', 'warehouse', 'finance', 'viewer');--> statement-breakpoint
CREATE TYPE "public"."media_processing_status" AS ENUM('pending', 'ready', 'failed');--> statement-breakpoint
CREATE TYPE "public"."product_media_role" AS ENUM('cover', 'gallery');--> statement-breakpoint
CREATE TYPE "public"."product_status" AS ENUM('draft', 'published', 'archived');--> statement-breakpoint
CREATE TYPE "public"."push_delivery_status" AS ENUM('queued', 'sent', 'failed');--> statement-breakpoint
CREATE TYPE "public"."reaction_type" AS ENUM('like', 'dislike', 'interested', 'favorite');--> statement-breakpoint
CREATE TYPE "public"."recycle_bin_status" AS ENUM('trashed', 'restored', 'purged');--> statement-breakpoint
CREATE TYPE "public"."recycle_resource_type" AS ENUM('media', 'album', 'product');--> statement-breakpoint
CREATE TYPE "public"."resumable_upload_status" AS ENUM('active', 'finalizing', 'completed', 'aborted');--> statement-breakpoint
CREATE TYPE "public"."target_type" AS ENUM('album', 'product');--> statement-breakpoint
CREATE TYPE "public"."task_kind" AS ENUM('upload', 'transcode', 'export', 'translation', 'report');--> statement-breakpoint
CREATE TYPE "public"."task_status" AS ENUM('queued', 'running', 'retry', 'cancelled', 'succeeded', 'failed');--> statement-breakpoint
CREATE TYPE "public"."taxonomy_entity_type" AS ENUM('product', 'media');--> statement-breakpoint
CREATE TYPE "public"."taxonomy_type" AS ENUM('brand', 'category', 'tag', 'media_tag', 'media_folder', 'pricing_group');--> statement-breakpoint
CREATE TABLE "album_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"album_id" uuid NOT NULL,
	"item_type" "album_item_type" NOT NULL,
	"media_id" uuid,
	"product_id" uuid,
	"caption" text,
	"sort_order" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "album_items_type_reference_check" CHECK (("album_items"."item_type" = 'media' AND "album_items"."media_id" IS NOT NULL AND "album_items"."product_id" IS NULL) OR ("album_items"."item_type" = 'product' AND "album_items"."media_id" IS NULL AND "album_items"."product_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "album_share_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"album_id" uuid NOT NULL,
	"pricing_group_id" uuid,
	"token_hash" text NOT NULL,
	"password_hash" text,
	"expires_at" timestamp with time zone NOT NULL,
	"created_by" uuid,
	"redeemed_at" timestamp with time zone,
	"access_session_hash" text,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "album_share_links_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "album_share_links_access_session_hash_unique" UNIQUE("access_session_hash")
);
--> statement-breakpoint
CREATE TABLE "albums" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"title" text NOT NULL,
	"slug" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"status" "album_status" DEFAULT 'draft' NOT NULL,
	"visibility" "album_visibility" DEFAULT 'private' NOT NULL,
	"cover_media_id" uuid,
	"allow_comments" boolean DEFAULT true NOT NULL,
	"allow_download" boolean DEFAULT false NOT NULL,
	"published_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"seo_title" text,
	"seo_description" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"purge_at" timestamp with time zone,
	CONSTRAINT "albums_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "analytics_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"event_type" text NOT NULL,
	"target_type" text NOT NULL,
	"target_id" uuid,
	"organization_id" uuid,
	"visitor_id" uuid,
	"channel" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audit_logs" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"organization_id" uuid,
	"admin_user_id" uuid,
	"action" text NOT NULL,
	"target_type" text NOT NULL,
	"target_id" uuid,
	"summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "batch_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"job_type" "batch_job_type" NOT NULL,
	"status" text DEFAULT 'preview' NOT NULL,
	"idempotency_key" text NOT NULL,
	"task_id" uuid,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"result" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "comments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"target_type" "target_type" NOT NULL,
	"target_id" uuid NOT NULL,
	"visitor_id" uuid,
	"display_name" text NOT NULL,
	"body" text NOT NULL,
	"status" "comment_status" DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "content_translations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"resource_type" "content_translation_resource" NOT NULL,
	"resource_id" uuid NOT NULL,
	"field" text NOT NULL,
	"source_locale" text NOT NULL,
	"target_locale" text NOT NULL,
	"source_hash" char(64) NOT NULL,
	"translated_text" text NOT NULL,
	"source" "content_translation_source" NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "content_translations_field_check" CHECK ("content_translations"."field" IN ('title', 'name', 'summary', 'description', 'specification', 'seoTitle', 'seoDescription')),
	CONSTRAINT "content_translations_locale_check" CHECK ("content_translations"."source_locale" IN ('zh-CN', 'en-US', 'es-ES') AND "content_translations"."target_locale" IN ('zh-CN', 'en-US', 'es-ES') AND "content_translations"."source_locale" <> "content_translations"."target_locale")
);
--> statement-breakpoint
CREATE TABLE "coupons" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"code" text NOT NULL,
	"discount_type" "coupon_discount_type" NOT NULL,
	"discount_value" bigint NOT NULL,
	"currency" char(3) NOT NULL,
	"minimum_subtotal_amount" bigint,
	"starts_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "coupons_code_format_check" CHECK ("coupons"."code" ~ '^[A-Z0-9_-]{3,32}$'),
	CONSTRAINT "coupons_discount_value_check" CHECK ("coupons"."discount_value" > 0 AND ("coupons"."discount_type" = 'fixed' OR "coupons"."discount_value" < 10000)),
	CONSTRAINT "coupons_minimum_subtotal_check" CHECK ("coupons"."minimum_subtotal_amount" IS NULL OR "coupons"."minimum_subtotal_amount" >= 0),
	CONSTRAINT "coupons_time_window_check" CHECK ("coupons"."expires_at" > "coupons"."starts_at")
);
--> statement-breakpoint
CREATE TABLE "entity_taxonomies" (
	"entity_type" "taxonomy_entity_type" NOT NULL,
	"entity_id" uuid NOT NULL,
	"taxonomy_id" uuid NOT NULL,
	CONSTRAINT "entity_taxonomies_entity_type_entity_id_taxonomy_id_pk" PRIMARY KEY("entity_type","entity_id","taxonomy_id")
);
--> statement-breakpoint
CREATE TABLE "leads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"target_type" "target_type" NOT NULL,
	"target_id" uuid NOT NULL,
	"name" text,
	"contact" text NOT NULL,
	"message" text,
	"consent_at" timestamp with time zone NOT NULL,
	"status" "lead_status" DEFAULT 'new' NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "media" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"folder_id" uuid,
	"storage_key" text NOT NULL,
	"original_name" text NOT NULL,
	"copy_text" text,
	"mime_type" text NOT NULL,
	"kind" "media_kind" DEFAULT 'image' NOT NULL,
	"publication_status" "media_publication_status" DEFAULT 'published' NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"byte_size" bigint NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"sha256" text NOT NULL,
	"perceptual_hash" text,
	"processing_error" text,
	"processing_status" "media_processing_status" DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"purge_at" timestamp with time zone,
	CONSTRAINT "media_storage_key_unique" UNIQUE("storage_key")
);
--> statement-breakpoint
CREATE TABLE "order_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"product_id" uuid,
	"variant_id" uuid,
	"product_name" text NOT NULL,
	"variant_name" text,
	"item_specification" text,
	"quantity" integer NOT NULL,
	"unit_price_amount" bigint NOT NULL,
	"line_total_amount" bigint NOT NULL,
	"currency" char(3) NOT NULL,
	CONSTRAINT "order_items_quantity_check" CHECK ("order_items"."quantity" > 0),
	CONSTRAINT "order_items_unit_price_check" CHECK ("order_items"."unit_price_amount" >= 0),
	CONSTRAINT "order_items_line_total_check" CHECK ("order_items"."line_total_amount" >= 0)
);
--> statement-breakpoint
CREATE TABLE "orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"album_id" uuid,
	"status" "order_status" DEFAULT 'submitted' NOT NULL,
	"payment_status" "order_payment_status" DEFAULT 'unpaid' NOT NULL,
	"payment_method" "order_payment_method",
	"stripe_session_id" text,
	"stripe_session_url" text,
	"stripe_session_expires_at" timestamp with time zone,
	"payment_attempt" integer DEFAULT 0 NOT NULL,
	"idempotency_key" text NOT NULL,
	"name" text,
	"contact" text NOT NULL,
	"consent_at" timestamp with time zone NOT NULL,
	"currency" char(3) NOT NULL,
	"subtotal_amount" bigint DEFAULT 0 NOT NULL,
	"discount_amount" bigint DEFAULT 0 NOT NULL,
	"coupon_code" text,
	"total_amount" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "orders_stripe_session_id_unique" UNIQUE("stripe_session_id"),
	CONSTRAINT "orders_idempotency_key_length_check" CHECK (char_length("orders"."idempotency_key") BETWEEN 16 AND 128),
	CONSTRAINT "orders_total_amount_check" CHECK ("orders"."total_amount" >= 0),
	CONSTRAINT "orders_discount_snapshot_check" CHECK ("orders"."subtotal_amount" >= 0 AND "orders"."discount_amount" >= 0 AND "orders"."discount_amount" <= "orders"."subtotal_amount" AND "orders"."total_amount" = "orders"."subtotal_amount" - "orders"."discount_amount")
);
--> statement-breakpoint
CREATE TABLE "organizations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"lifecycle_status" "organization_lifecycle_status" DEFAULT 'active' NOT NULL,
	"last_activity_at" timestamp with time zone DEFAULT now() NOT NULL,
	"frozen_at" timestamp with time zone,
	"freeze_reason" text,
	"recovery_until" timestamp with time zone,
	"plan" "membership_plan" DEFAULT 'free' NOT NULL,
	"storage_quota_bytes" bigint DEFAULT 5368709120 NOT NULL,
	"single_file_max_bytes" bigint DEFAULT 104857600 NOT NULL,
	"max_video_bytes" bigint DEFAULT 524288000 NOT NULL,
	"max_media_files" integer DEFAULT 10000 NOT NULL,
	"max_upload_files" integer DEFAULT 20 NOT NULL,
	"warning_percent" integer DEFAULT 80 NOT NULL,
	"recycle_retention_days" integer DEFAULT 30 NOT NULL,
	"used_bytes" bigint DEFAULT 0 NOT NULL,
	"reserved_bytes" bigint DEFAULT 0 NOT NULL,
	"media_count" integer DEFAULT 0 NOT NULL,
	"reserved_media_count" integer DEFAULT 0 NOT NULL,
	"storage_version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "product_media" (
	"product_id" uuid NOT NULL,
	"media_id" uuid NOT NULL,
	"sort_order" integer NOT NULL,
	"role" "product_media_role" DEFAULT 'gallery' NOT NULL,
	CONSTRAINT "product_media_product_id_media_id_pk" PRIMARY KEY("product_id","media_id")
);
--> statement-breakpoint
CREATE TABLE "product_price_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"pricing_group_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"variant_id" uuid,
	"min_quantity" integer NOT NULL,
	"price_amount" bigint NOT NULL,
	"currency" char(3) NOT NULL,
	"valid_from" timestamp with time zone NOT NULL,
	"valid_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_price_rules_min_quantity_check" CHECK ("product_price_rules"."min_quantity" > 0),
	CONSTRAINT "product_price_rules_price_amount_check" CHECK ("product_price_rules"."price_amount" >= 0),
	CONSTRAINT "product_price_rules_valid_range_check" CHECK ("product_price_rules"."valid_until" IS NULL OR "product_price_rules"."valid_until" > "product_price_rules"."valid_from")
);
--> statement-breakpoint
CREATE TABLE "product_variants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"product_id" uuid NOT NULL,
	"name" text NOT NULL,
	"sku" text NOT NULL,
	"item_number" text,
	"specification" text,
	"price_amount" bigint,
	"currency" char(3) NOT NULL,
	"availability" "product_availability" DEFAULT 'available' NOT NULL,
	"min_order_quantity" integer DEFAULT 1 NOT NULL,
	"mix_batch_rule" text,
	"is_default" boolean DEFAULT false NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "products" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"summary" text,
	"description" text DEFAULT '' NOT NULL,
	"brand_id" uuid,
	"status" "product_status" DEFAULT 'draft' NOT NULL,
	"first_published_at" timestamp with time zone,
	"cover_media_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"purge_at" timestamp with time zone,
	CONSTRAINT "products_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "push_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"subscription_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"status" "push_delivery_status" DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error_code" text,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "push_subscriptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"visitor_id" uuid NOT NULL,
	"endpoint_hash" text NOT NULL,
	"endpoint_ciphertext" text NOT NULL,
	"keys_ciphertext" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "push_subscriptions_endpoint_hash_unique" UNIQUE("endpoint_hash")
);
--> statement-breakpoint
CREATE TABLE "reactions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"visitor_id" uuid NOT NULL,
	"target_type" "target_type" NOT NULL,
	"target_id" uuid NOT NULL,
	"reaction_type" "reaction_type" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "recycle_bin_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"resource_type" "recycle_resource_type" NOT NULL,
	"resource_id" uuid NOT NULL,
	"deleted_at" timestamp with time zone NOT NULL,
	"purge_at" timestamp with time zone NOT NULL,
	"deleted_by" uuid,
	"original_state" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" "recycle_bin_status" DEFAULT 'trashed' NOT NULL,
	"restored_at" timestamp with time zone,
	"purged_at" timestamp with time zone,
	"storage_prefix" text,
	"cleanup_pending" boolean DEFAULT false NOT NULL,
	"cleanup_error" text,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "resumable_upload_sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"owner_id" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" "resumable_upload_status" DEFAULT 'active' NOT NULL,
	"finalization_owner" text,
	"finalization_lease_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"token_hash" text NOT NULL,
	"admin_user_id" uuid NOT NULL,
	"organization_id" uuid,
	"device_name" text DEFAULT 'Browser' NOT NULL,
	"platform" "device_platform" DEFAULT 'browser' NOT NULL,
	"revoked_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"user_agent_hint" text,
	CONSTRAINT "sessions_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "store_settings" (
	"organization_id" uuid NOT NULL,
	"key" text NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "store_settings_organization_id_key_pk" PRIMARY KEY("organization_id","key")
);
--> statement-breakpoint
CREATE TABLE "stripe_webhook_events" (
	"id" text PRIMARY KEY NOT NULL,
	"order_id" uuid NOT NULL,
	"event_type" text NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "task_queue_tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" text NOT NULL,
	"kind" "task_kind" NOT NULL,
	"payload" jsonb NOT NULL,
	"idempotency_key" text NOT NULL,
	"status" "task_status" DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 3 NOT NULL,
	"available_at" timestamp with time zone DEFAULT now() NOT NULL,
	"worker_id" text,
	"lease_token" text,
	"lease_until" timestamp with time zone,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "taxonomies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"type" "taxonomy_type" NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "visitors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"visitor_key_hash" text NOT NULL,
	"new_arrival_alerts" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "visitors_visitor_key_hash_unique" UNIQUE("visitor_key_hash")
);
--> statement-breakpoint
ALTER TABLE "album_items" ADD CONSTRAINT "album_items_album_id_albums_id_fk" FOREIGN KEY ("album_id") REFERENCES "public"."albums"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "album_items" ADD CONSTRAINT "album_items_media_id_media_id_fk" FOREIGN KEY ("media_id") REFERENCES "public"."media"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "album_items" ADD CONSTRAINT "album_items_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "album_share_links" ADD CONSTRAINT "album_share_links_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "album_share_links" ADD CONSTRAINT "album_share_links_album_id_albums_id_fk" FOREIGN KEY ("album_id") REFERENCES "public"."albums"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "album_share_links" ADD CONSTRAINT "album_share_links_pricing_group_id_taxonomies_id_fk" FOREIGN KEY ("pricing_group_id") REFERENCES "public"."taxonomies"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "albums" ADD CONSTRAINT "albums_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "albums" ADD CONSTRAINT "albums_cover_media_id_media_id_fk" FOREIGN KEY ("cover_media_id") REFERENCES "public"."media"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analytics_events" ADD CONSTRAINT "analytics_events_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analytics_events" ADD CONSTRAINT "analytics_events_visitor_id_visitors_id_fk" FOREIGN KEY ("visitor_id") REFERENCES "public"."visitors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "batch_jobs" ADD CONSTRAINT "batch_jobs_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_visitor_id_visitors_id_fk" FOREIGN KEY ("visitor_id") REFERENCES "public"."visitors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_translations" ADD CONSTRAINT "content_translations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "entity_taxonomies" ADD CONSTRAINT "entity_taxonomies_taxonomy_id_taxonomies_id_fk" FOREIGN KEY ("taxonomy_id") REFERENCES "public"."taxonomies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media" ADD CONSTRAINT "media_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media" ADD CONSTRAINT "media_folder_id_taxonomies_id_fk" FOREIGN KEY ("folder_id") REFERENCES "public"."taxonomies"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_variant_id_product_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variants"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_album_id_albums_id_fk" FOREIGN KEY ("album_id") REFERENCES "public"."albums"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_media" ADD CONSTRAINT "product_media_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_media" ADD CONSTRAINT "product_media_media_id_media_id_fk" FOREIGN KEY ("media_id") REFERENCES "public"."media"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_price_rules" ADD CONSTRAINT "product_price_rules_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_price_rules" ADD CONSTRAINT "product_price_rules_pricing_group_id_taxonomies_id_fk" FOREIGN KEY ("pricing_group_id") REFERENCES "public"."taxonomies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_price_rules" ADD CONSTRAINT "product_price_rules_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_price_rules" ADD CONSTRAINT "product_price_rules_variant_id_product_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_brand_id_taxonomies_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."taxonomies"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_cover_media_id_media_id_fk" FOREIGN KEY ("cover_media_id") REFERENCES "public"."media"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_deliveries" ADD CONSTRAINT "push_deliveries_subscription_id_push_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."push_subscriptions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_deliveries" ADD CONSTRAINT "push_deliveries_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_visitor_id_visitors_id_fk" FOREIGN KEY ("visitor_id") REFERENCES "public"."visitors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reactions" ADD CONSTRAINT "reactions_visitor_id_visitors_id_fk" FOREIGN KEY ("visitor_id") REFERENCES "public"."visitors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recycle_bin_items" ADD CONSTRAINT "recycle_bin_items_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_settings" ADD CONSTRAINT "store_settings_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stripe_webhook_events" ADD CONSTRAINT "stripe_webhook_events_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "taxonomies" ADD CONSTRAINT "taxonomies_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "album_items_album_sort_idx" ON "album_items" USING btree ("album_id","sort_order");--> statement-breakpoint
CREATE INDEX "album_share_links_album_idx" ON "album_share_links" USING btree ("organization_id","album_id");--> statement-breakpoint
CREATE INDEX "album_share_links_expiry_idx" ON "album_share_links" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "albums_organization_idx" ON "albums" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "albums_public_feed_idx" ON "albums" USING btree ("organization_id","status","visibility","updated_at");--> statement-breakpoint
CREATE INDEX "analytics_events_created_at_idx" ON "analytics_events" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "analytics_events_type_target_idx" ON "analytics_events" USING btree ("event_type","target_id");--> statement-breakpoint
CREATE INDEX "analytics_events_organization_idx" ON "analytics_events" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "audit_logs_created_at_idx" ON "audit_logs" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "audit_logs_organization_idx" ON "audit_logs" USING btree ("organization_id");--> statement-breakpoint
CREATE UNIQUE INDEX "batch_jobs_org_type_idempotency_uidx" ON "batch_jobs" USING btree ("organization_id","job_type","idempotency_key");--> statement-breakpoint
CREATE INDEX "batch_jobs_org_type_created_idx" ON "batch_jobs" USING btree ("organization_id","job_type","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "content_translations_scope_uidx" ON "content_translations" USING btree ("organization_id","resource_type","resource_id","field","target_locale");--> statement-breakpoint
CREATE INDEX "content_translations_resource_idx" ON "content_translations" USING btree ("organization_id","resource_type","resource_id");--> statement-breakpoint
CREATE UNIQUE INDEX "coupons_organization_code_uidx" ON "coupons" USING btree ("organization_id","code");--> statement-breakpoint
CREATE INDEX "entity_taxonomies_taxonomy_idx" ON "entity_taxonomies" USING btree ("taxonomy_id");--> statement-breakpoint
CREATE INDEX "leads_organization_status_created_idx" ON "leads" USING btree ("organization_id","status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "media_sha256_idx" ON "media" USING btree ("organization_id","sha256");--> statement-breakpoint
CREATE INDEX "media_perceptual_hash_idx" ON "media" USING btree ("organization_id","perceptual_hash");--> statement-breakpoint
CREATE INDEX "media_organization_idx" ON "media" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "media_folder_idx" ON "media" USING btree ("organization_id","folder_id");--> statement-breakpoint
CREATE INDEX "media_publication_sort_idx" ON "media" USING btree ("organization_id","publication_status","sort_order");--> statement-breakpoint
CREATE INDEX "order_items_order_idx" ON "order_items" USING btree ("order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "orders_organization_idempotency_uidx" ON "orders" USING btree ("organization_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "orders_organization_status_created_idx" ON "orders" USING btree ("organization_id","status","created_at");--> statement-breakpoint
CREATE INDEX "organizations_lifecycle_idx" ON "organizations" USING btree ("lifecycle_status","last_activity_at");--> statement-breakpoint
CREATE INDEX "product_price_rules_lookup_idx" ON "product_price_rules" USING btree ("organization_id","pricing_group_id","product_id","variant_id","min_quantity");--> statement-breakpoint
CREATE UNIQUE INDEX "product_variants_product_sku_uidx" ON "product_variants" USING btree ("product_id","sku");--> statement-breakpoint
CREATE INDEX "product_variants_product_sort_idx" ON "product_variants" USING btree ("product_id","sort_order");--> statement-breakpoint
CREATE INDEX "product_variants_item_number_idx" ON "product_variants" USING btree ("item_number");--> statement-breakpoint
CREATE INDEX "products_organization_idx" ON "products" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "products_public_search_idx" ON "products" USING btree ("organization_id","status","deleted_at","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "push_deliveries_subscription_product_idx" ON "push_deliveries" USING btree ("subscription_id","product_id");--> statement-breakpoint
CREATE INDEX "push_deliveries_product_status_idx" ON "push_deliveries" USING btree ("product_id","status");--> statement-breakpoint
CREATE INDEX "push_subscriptions_visitor_idx" ON "push_subscriptions" USING btree ("visitor_id","active");--> statement-breakpoint
CREATE UNIQUE INDEX "reactions_visitor_target_type_idx" ON "reactions" USING btree ("visitor_id","target_type","target_id","reaction_type");--> statement-breakpoint
CREATE UNIQUE INDEX "reactions_visitor_target_state_idx" ON "reactions" USING btree ("visitor_id","target_type","target_id") WHERE "reactions"."reaction_type" in ('like', 'dislike');--> statement-breakpoint
CREATE UNIQUE INDEX "recycle_bin_resource_idx" ON "recycle_bin_items" USING btree ("organization_id","resource_type","resource_id");--> statement-breakpoint
CREATE INDEX "recycle_bin_purge_idx" ON "recycle_bin_items" USING btree ("organization_id","status","purge_at");--> statement-breakpoint
CREATE INDEX "resumable_upload_status_lease_idx" ON "resumable_upload_sessions" USING btree ("status","finalization_lease_until");--> statement-breakpoint
CREATE INDEX "resumable_upload_organization_idx" ON "resumable_upload_sessions" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "sessions_admin_user_id_idx" ON "sessions" USING btree ("admin_user_id");--> statement-breakpoint
CREATE INDEX "sessions_organization_id_idx" ON "sessions" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "store_settings_organization_idx" ON "store_settings" USING btree ("organization_id");--> statement-breakpoint
CREATE UNIQUE INDEX "task_queue_org_idempotency_idx" ON "task_queue_tasks" USING btree ("organization_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "task_queue_claim_idx" ON "task_queue_tasks" USING btree ("status","available_at","created_at");--> statement-breakpoint
CREATE INDEX "task_queue_lease_idx" ON "task_queue_tasks" USING btree ("status","lease_until");--> statement-breakpoint
CREATE UNIQUE INDEX "taxonomies_org_type_slug_uidx" ON "taxonomies" USING btree ("organization_id","type","slug");--> statement-breakpoint
CREATE UNIQUE INDEX "taxonomies_org_type_name_uidx" ON "taxonomies" USING btree ("organization_id","type","name");--> statement-breakpoint
CREATE INDEX "taxonomies_org_type_idx" ON "taxonomies" USING btree ("organization_id","type");