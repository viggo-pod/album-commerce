-- P0 安全修复：清理可能经幂等缓存落库的私密分享明文响应
DELETE FROM "api_idempotency_records" WHERE "scope" LIKE 'admin.share_link.create:%';--> statement-breakpoint
-- 短链 DB 约束：永久禁止写入明文 share 类型
DELETE FROM "short_links" WHERE "target_type" NOT IN ('album', 'product', 'order');--> statement-breakpoint
ALTER TABLE "short_links" DROP CONSTRAINT IF EXISTS "short_links_target_type_check";--> statement-breakpoint
ALTER TABLE "short_links" ADD CONSTRAINT "short_links_target_type_check" CHECK ("target_type" IN ('album', 'product', 'order'));--> statement-breakpoint
-- 互动列表游标分页索引
CREATE INDEX IF NOT EXISTS "reactions_updated_created_id_idx" ON "reactions" USING btree ("updated_at", "created_at", "id");--> statement-breakpoint
-- 清理僵尸配置键（analyticsRetentionDays 已永久保留，themePrimaryColor/themeAccentColor 前端零引用）
DELETE FROM "store_settings" WHERE "key" IN ('analyticsRetentionDays', 'themePrimaryColor', 'themeAccentColor');--> statement-breakpoint
-- 删除孤儿枚举 organization_role（零表引用）
DROP TYPE IF EXISTS "public"."organization_role";--> statement-breakpoint
-- 裁剪 organizations 多租户冻结/套餐死列及对应索引与枚举
DROP INDEX IF EXISTS "organizations_lifecycle_idx";--> statement-breakpoint
ALTER TABLE "organizations" DROP COLUMN IF EXISTS "lifecycle_status";--> statement-breakpoint
ALTER TABLE "organizations" DROP COLUMN IF EXISTS "last_activity_at";--> statement-breakpoint
ALTER TABLE "organizations" DROP COLUMN IF EXISTS "frozen_at";--> statement-breakpoint
ALTER TABLE "organizations" DROP COLUMN IF EXISTS "freeze_reason";--> statement-breakpoint
ALTER TABLE "organizations" DROP COLUMN IF EXISTS "plan";--> statement-breakpoint
ALTER TABLE "organizations" DROP COLUMN IF EXISTS "warning_percent";--> statement-breakpoint
DROP TYPE IF EXISTS "public"."organization_lifecycle_status";--> statement-breakpoint
DROP TYPE IF EXISTS "public"."membership_plan";--> statement-breakpoint
-- 收敛 album_visibility 枚举，移除死值 password_later
UPDATE "albums" SET "visibility" = 'private' WHERE "visibility"::text = 'password_later';--> statement-breakpoint
ALTER TABLE "albums" ALTER COLUMN "visibility" DROP DEFAULT;--> statement-breakpoint
CREATE TYPE "public"."album_visibility_new" AS ENUM('public', 'private');--> statement-breakpoint
ALTER TABLE "albums" ALTER COLUMN "visibility" TYPE "public"."album_visibility_new" USING "visibility"::text::"public"."album_visibility_new";--> statement-breakpoint
DROP TYPE "public"."album_visibility";--> statement-breakpoint
ALTER TYPE "public"."album_visibility_new" RENAME TO "album_visibility";--> statement-breakpoint
ALTER TABLE "albums" ALTER COLUMN "visibility" SET DEFAULT 'private';--> statement-breakpoint
-- 收敛 device_platform 枚举，移除单店禁用的 electron/ios
UPDATE "sessions" SET "platform" = 'unknown' WHERE "platform"::text IN ('electron', 'ios');--> statement-breakpoint
ALTER TABLE "sessions" ALTER COLUMN "platform" DROP DEFAULT;--> statement-breakpoint
CREATE TYPE "public"."device_platform_new" AS ENUM('browser', 'unknown');--> statement-breakpoint
ALTER TABLE "sessions" ALTER COLUMN "platform" TYPE "public"."device_platform_new" USING "platform"::text::"public"."device_platform_new";--> statement-breakpoint
DROP TYPE "public"."device_platform";--> statement-breakpoint
ALTER TYPE "public"."device_platform_new" RENAME TO "device_platform";--> statement-breakpoint
ALTER TABLE "sessions" ALTER COLUMN "platform" SET DEFAULT 'browser';--> statement-breakpoint
-- 收敛 task_kind 枚举，移除无生产者的 export
DELETE FROM "task_queue_tasks" WHERE "kind"::text = 'export';--> statement-breakpoint
CREATE TYPE "public"."task_kind_new" AS ENUM('upload', 'transcode', 'translation', 'report');--> statement-breakpoint
ALTER TABLE "task_queue_tasks" ALTER COLUMN "kind" TYPE "public"."task_kind_new" USING "kind"::text::"public"."task_kind_new";--> statement-breakpoint
DROP TYPE "public"."task_kind";--> statement-breakpoint
ALTER TYPE "public"."task_kind_new" RENAME TO "task_kind";
