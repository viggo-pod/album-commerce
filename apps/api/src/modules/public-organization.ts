import { and, asc, eq, isNull, sql } from 'drizzle-orm';

import { albums, organizations, products } from '../db/schema.js';
import type { Database } from '../infra/database.js';

export interface PublicOrganizationState {
  organizationId: string | null;
  hasPublicCatalog: boolean;
}

/**
 * 统一解析公开站点的目标组织与对外开店状态：
 * 1. 若存在已发布公开相册或已发布商品的组织，优先定位该已开店组织（兼容多组织切换后的公开归属）；
 * 2. 若所有组织均没有任何已发布公开内容，则标记 hasPublicCatalog=false，避免空站点暴露测试/种子组织店名。
 */
export async function resolvePublicOrganizationState(
  database: Database,
): Promise<PublicOrganizationState> {
  const [firstOrganization] = await database
    .select({ id: organizations.id })
    .from(organizations)
    .orderBy(
      sql`CASE WHEN lower(trim(${organizations.name})) = 'legacy organization' THEN 0 ELSE 1 END`,
      asc(organizations.createdAt),
      asc(organizations.id),
    )
    .limit(1);

  if (!firstOrganization) {
    return { organizationId: null, hasPublicCatalog: false };
  }

  // 查询任一包含已发布公开相册或已发布商品的组织（按组织创建时间稳定排序）
  const [activePublicAlbumOrg] = await database
    .select({ organizationId: albums.organizationId })
    .from(albums)
    .innerJoin(organizations, eq(albums.organizationId, organizations.id))
    .where(
      and(
        isNull(albums.deletedAt),
        eq(albums.status, 'published'),
        eq(albums.visibility, 'public'),
      ),
    )
    .orderBy(
      sql`CASE WHEN lower(trim(${organizations.name})) = 'legacy organization' THEN 0 ELSE 1 END`,
      asc(organizations.createdAt),
      asc(organizations.id),
    )
    .limit(1);

  if (activePublicAlbumOrg) {
    return {
      organizationId: activePublicAlbumOrg.organizationId,
      hasPublicCatalog: true,
    };
  }

  const [activePublicProductOrg] = await database
    .select({ organizationId: products.organizationId })
    .from(products)
    .innerJoin(organizations, eq(products.organizationId, organizations.id))
    .where(and(isNull(products.deletedAt), eq(products.status, 'published')))
    .orderBy(
      sql`CASE WHEN lower(trim(${organizations.name})) = 'legacy organization' THEN 0 ELSE 1 END`,
      asc(organizations.createdAt),
      asc(organizations.id),
    )
    .limit(1);

  if (activePublicProductOrg) {
    return {
      organizationId: activePublicProductOrg.organizationId,
      hasPublicCatalog: true,
    };
  }

  return {
    organizationId: firstOrganization.id,
    hasPublicCatalog: false,
  };
}

/**
 * 解析公开接口默认关联的规范组织 ID。
 */
export async function canonicalPublicOrganizationId(
  database: Database,
): Promise<string | null> {
  const { organizationId } = await resolvePublicOrganizationState(database);
  return organizationId;
}
