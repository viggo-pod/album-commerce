ALTER TABLE "organizations" ALTER COLUMN "single_file_max_bytes" SET DEFAULT 134217728;
--> statement-breakpoint
UPDATE "organizations" SET "single_file_max_bytes" = 134217728 WHERE "single_file_max_bytes" = 104857600;
