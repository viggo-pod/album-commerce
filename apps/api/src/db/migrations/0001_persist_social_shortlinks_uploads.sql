CREATE TABLE "short_links" (
	"code" text PRIMARY KEY NOT NULL,
	"target_type" text NOT NULL,
	"target_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "social_profiles" (
	"handle" text PRIMARY KEY NOT NULL,
	"display_name" text NOT NULL,
	"role" text DEFAULT 'buyer' NOT NULL,
	"social_links" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"privacy" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "social_recovery_bindings" (
	"secret_hash" text PRIMARY KEY NOT NULL,
	"handle" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "social_relations" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"owner_handle" text NOT NULL,
	"peer_handle" text NOT NULL,
	"status" text NOT NULL,
	"initiated_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "social_saved_albums" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"owner_handle" text NOT NULL,
	"slug" text NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"cover_url" text,
	"saved_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "social_shares" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"from_handle" text NOT NULL,
	"to_handle" text NOT NULL,
	"product_slug" text NOT NULL,
	"product_name" text NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "resumable_upload_sessions" ADD COLUMN "reservation_id" text;--> statement-breakpoint
ALTER TABLE "social_recovery_bindings" ADD CONSTRAINT "social_recovery_bindings_handle_social_profiles_handle_fk" FOREIGN KEY ("handle") REFERENCES "public"."social_profiles"("handle") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_relations" ADD CONSTRAINT "social_relations_owner_handle_social_profiles_handle_fk" FOREIGN KEY ("owner_handle") REFERENCES "public"."social_profiles"("handle") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_relations" ADD CONSTRAINT "social_relations_peer_handle_social_profiles_handle_fk" FOREIGN KEY ("peer_handle") REFERENCES "public"."social_profiles"("handle") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_saved_albums" ADD CONSTRAINT "social_saved_albums_owner_handle_social_profiles_handle_fk" FOREIGN KEY ("owner_handle") REFERENCES "public"."social_profiles"("handle") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_shares" ADD CONSTRAINT "social_shares_to_handle_social_profiles_handle_fk" FOREIGN KEY ("to_handle") REFERENCES "public"."social_profiles"("handle") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "short_links_target_uidx" ON "short_links" USING btree ("target_type","target_key");--> statement-breakpoint
CREATE INDEX "social_profiles_created_at_idx" ON "social_profiles" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "social_relations_owner_peer_uidx" ON "social_relations" USING btree ("owner_handle","peer_handle");--> statement-breakpoint
CREATE UNIQUE INDEX "social_saved_albums_owner_slug_uidx" ON "social_saved_albums" USING btree ("owner_handle","slug");--> statement-breakpoint
CREATE INDEX "social_shares_to_handle_idx" ON "social_shares" USING btree ("to_handle","created_at");