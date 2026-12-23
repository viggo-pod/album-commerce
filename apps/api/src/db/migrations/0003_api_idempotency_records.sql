CREATE TABLE IF NOT EXISTS "api_idempotency_records" (
	"scope" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"status_code" integer NOT NULL,
	"response_body" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "api_idempotency_records_pkey" PRIMARY KEY("scope","idempotency_key")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "api_idempotency_records_expires_at_idx" ON "api_idempotency_records" USING btree ("expires_at");
