import { and, eq } from 'drizzle-orm';
import { taxonomies } from '../db/schema.js';
import type { Database } from './database.js';
import { isDatabaseErrorCode } from '../modules/validation-helpers.js';

export type OrganizationTaxonomyType =
  | 'brand'
  | 'category'
  | 'tag'
  | 'media_folder'
  | 'media_tag';

/** 按组织、类型与名称幂等查询或创建分类目录项，避免并发或重试触发 409 冲突。 */
export async function findOrCreateOrganizationTaxonomy(options: {
  database: Database;
  organizationId: string;
  type: OrganizationTaxonomyType;
  name: string;
  slug: string;
}): Promise<{
  record: typeof taxonomies.$inferSelect;
  created: boolean;
}> {
  const { database, organizationId, type, name, slug } = options;
  const [existing] = await database
    .select()
    .from(taxonomies)
    .where(
      and(
        eq(taxonomies.organizationId, organizationId),
        eq(taxonomies.type, type),
        eq(taxonomies.name, name),
      ),
    )
    .limit(1);
  if (existing) {
    return { record: existing, created: false };
  }

  try {
    const [inserted] = await database
      .insert(taxonomies)
      .values({ organizationId, type, name, slug })
      .returning();
    if (inserted) {
      return { record: inserted, created: true };
    }
  } catch (error) {
    if (!isDatabaseErrorCode(error, '23505')) {
      throw error;
    }
  }

  const [bySlug] = await database
    .select()
    .from(taxonomies)
    .where(
      and(
        eq(taxonomies.organizationId, organizationId),
        eq(taxonomies.type, type),
        eq(taxonomies.slug, slug),
      ),
    )
    .limit(1);
  if (bySlug) {
    return { record: bySlug, created: false };
  }
  const [byName] = await database
    .select()
    .from(taxonomies)
    .where(
      and(
        eq(taxonomies.organizationId, organizationId),
        eq(taxonomies.type, type),
        eq(taxonomies.name, name),
      ),
    )
    .limit(1);
  if (byName) {
    return { record: byName, created: false };
  }
  throw new Error(`Failed to resolve ${type} taxonomy`);
}
