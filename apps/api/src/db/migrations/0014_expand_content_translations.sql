-- 扩展内容翻译实体枚举与字段检查约束以覆盖规格变体、分类/标签与相册条目说明
ALTER TYPE "public"."content_translation_resource" ADD VALUE IF NOT EXISTS 'product_variant';
ALTER TYPE "public"."content_translation_resource" ADD VALUE IF NOT EXISTS 'taxonomy';
ALTER TYPE "public"."content_translation_resource" ADD VALUE IF NOT EXISTS 'album_item';

ALTER TABLE "content_translations" DROP CONSTRAINT IF EXISTS "content_translations_field_check";
ALTER TABLE "content_translations" ADD CONSTRAINT "content_translations_field_check" CHECK (
  "field" IN ('title', 'name', 'summary', 'description', 'specification', 'seoTitle', 'seoDescription', 'mixBatchRule', 'caption')
);
