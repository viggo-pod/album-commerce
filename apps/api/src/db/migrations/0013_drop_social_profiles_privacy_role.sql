-- 清理已下线好友与旧权限模型残留的 social_profiles 死列
ALTER TABLE "social_profiles" DROP COLUMN IF EXISTS "privacy";
ALTER TABLE "social_profiles" DROP COLUMN IF EXISTS "role";
