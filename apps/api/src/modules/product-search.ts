import {
  and,
  asc,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  isNull,
  lte,
  or,
  sql,
} from 'drizzle-orm';
import { z } from 'zod';

import {
  albumItems,
  albums,
  entityTaxonomies,
  newArrivalCampaignItems,
  newArrivalCampaigns,
  productVariants,
  products,
  taxonomies,
} from '../db/schema.js';
import type { Database } from '../infra/database.js';
import { albumNotExpired } from './album-lifecycle.js';
import {
  emptyAdminReactionCounts,
  loadBatchAdminReactionCounts,
} from './engagement.js';
import { escapeLikePattern } from './validation-helpers.js';

const statusValues = ['draft', 'published', 'archived'] as const;
const sortValues = [
  'createdAt',
  'updatedAt',
  'publicPublishedAt',
  'name',
  'itemNumber',
] as const;

export const productSearchQuerySchema = z
  .object({
    q: z.string().trim().max(100).optional(),
    itemNumber: z.string().trim().max(100).optional(),
    category: z.string().trim().max(100).optional(),
    arrivalCampaignId: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z.uuid().optional(),
    ),
    newArrivalsOnly: z.preprocess((value) => {
      if (value === '' || value === undefined) return undefined;
      if (typeof value === 'boolean') return value;
      if (typeof value === 'string') {
        const normalized = value.trim().toLowerCase();
        if (normalized === 'true' || normalized === '1') return true;
        if (normalized === 'false' || normalized === '0') return false;
      }
      return value;
    }, z.boolean().optional()),
    status: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z.enum(statusValues).optional(),
    ),
    createdFrom: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z.coerce.date().optional(),
    ),
    // 纯日期 YYYY-MM-DD 按当天结束时间 (23:59:59.999Z) 截止，避免选“今天”或同日截止时漏掉当天创建商品
    createdTo: z.preprocess((value) => {
      if (value === '' || value === undefined) return undefined;
      if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
        return `${value.trim()}T23:59:59.999Z`;
      }
      return value;
    }, z.coerce.date().optional()),
    sort: z.enum(sortValues).default('createdAt'),
    direction: z.enum(['asc', 'desc']).default('desc'),
    page: z.coerce.number().int().min(1).max(10_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(50).default(20),
  })
  .strict()
  .refine(
    (q) => !q.createdFrom || !q.createdTo || q.createdFrom <= q.createdTo,
    { message: 'createdFrom must be less than or equal to createdTo' },
  );

export type ProductSearchQuery = z.infer<typeof productSearchQuerySchema>;

type SearchOptions = ProductSearchQuery & { publicOnly?: boolean };

export async function searchProducts(
  database: Database,
  organizationId: string,
  input: SearchOptions,
) {
  const filters = [
    isNull(products.deletedAt),
    eq(products.organizationId, organizationId),
  ];
  if (input.status) filters.push(eq(products.status, input.status));
  if (input.q) {
    const keyword = `%${escapeLikePattern(input.q)}%`;
    filters.push(
      or(
        ilike(products.name, keyword),
        ilike(productVariants.sku, keyword),
        ilike(productVariants.itemNumber, keyword),
        ilike(products.summary, keyword),
      )!,
    );
  }
  if (input.itemNumber) {
    filters.push(
      ilike(productVariants.itemNumber, `%${escapeLikePattern(input.itemNumber)}%`),
    );
  }
  if (input.createdFrom) {
    filters.push(gte(products.createdAt, input.createdFrom));
  }
  if (input.createdTo) {
    filters.push(lte(products.createdAt, input.createdTo));
  }

  if (input.category) {
    const isCategoryId = z.uuid().safeParse(input.category).success;
    const categoryIdentity = isCategoryId
      ? or(
          eq(taxonomies.id, input.category),
          eq(taxonomies.slug, input.category),
        )
      : eq(taxonomies.slug, input.category);
    const categoryRows = await database
      .select({ id: taxonomies.id })
      .from(taxonomies)
      .where(
        and(
          eq(taxonomies.organizationId, organizationId),
          eq(taxonomies.type, 'category'),
          categoryIdentity,
        ),
      );
    const categoryIds = categoryRows.map((row) => row.id);
    if (!categoryIds.length) return emptySearchResult(input);
    const productRows = await database
      .select({ productId: entityTaxonomies.entityId })
      .from(entityTaxonomies)
      .where(
        and(
          eq(entityTaxonomies.entityType, 'product'),
          inArray(entityTaxonomies.taxonomyId, categoryIds),
        ),
      );
    const productIds = Array.from(
      new Set(productRows.map((row) => row.productId)),
    );
    if (!productIds.length) return emptySearchResult(input);
    filters.push(inArray(products.id, productIds));
  }

  if (input.publicOnly) {
    // 直接在 SQL 层以 EXISTS 半连接过滤公开商品，避免拉取全量 UUID 回应用层拼接大 IN 列表
    filters.push(
      sql`EXISTS (
        SELECT 1
        FROM ${albumItems}
        INNER JOIN ${albums} ON ${albums.id} = ${albumItems.albumId}
        WHERE ${albumItems.productId} = ${products.id}
          AND ${albums.organizationId} = ${organizationId}
          AND ${albums.status} = 'published'
          AND ${albumNotExpired()}
          AND ${albums.visibility} = 'public'
          AND ${albums.deletedAt} IS NULL
      )`,
    );
    filters.push(eq(products.status, 'published'));
  }

  if (input.newArrivalsOnly) {
    filters.push(sql`${products.publicFirstPublishedAt} IS NOT NULL`);
  }

  if (input.arrivalCampaignId) {
    const campaignRows = await database
      .select({ productId: newArrivalCampaignItems.productId })
      .from(newArrivalCampaignItems)
      .innerJoin(
        newArrivalCampaigns,
        eq(newArrivalCampaignItems.campaignId, newArrivalCampaigns.id),
      )
      .where(
        and(
          eq(newArrivalCampaignItems.campaignId, input.arrivalCampaignId),
          eq(newArrivalCampaigns.organizationId, organizationId),
        ),
      );
    const campaignProductIds = Array.from(
      new Set(campaignRows.map((row) => row.productId)),
    );
    if (!campaignProductIds.length) return emptySearchResult(input);
    filters.push(inArray(products.id, campaignProductIds));
  }

  const where = and(...filters);
  const orderColumn = {
    createdAt: products.createdAt,
    updatedAt: products.updatedAt,
    publicPublishedAt: sql`COALESCE(${products.publicFirstPublishedAt}, ${products.createdAt})`,
    name: products.name,
    itemNumber: productVariants.itemNumber,
  }[input.sort];
  const order =
    input.direction === 'asc' ? asc(orderColumn) : desc(orderColumn);
  const needsVariantFilter = Boolean(input.q || input.itemNumber);
  const countQuery = database
    .select({ total: sql<number>`count(*)` })
    .from(products);
  const countRows = await (needsVariantFilter
    ? countQuery.leftJoin(
        productVariants,
        and(
          eq(productVariants.productId, products.id),
          eq(productVariants.isDefault, true),
        ),
      )
    : countQuery
  ).where(where);
  const total = Number(countRows[0]?.total ?? 0);
  const joinedRows = await database
    .select({ product: products, variant: productVariants })
    .from(products)
    .leftJoin(
      productVariants,
      and(
        eq(productVariants.productId, products.id),
        eq(productVariants.isDefault, true),
      ),
    )
    .where(where)
    .orderBy(order, asc(products.id))
    .limit(input.pageSize)
    .offset((input.page - 1) * input.pageSize);
  // 批量查询本页商品关联的分类标签，避免列表渲染出现 N+1 查询
  const categoriesByProductId = new Map<
    string,
    Array<{ id: string; name: string; slug: string }>
  >();
  const pageProductIds = joinedRows.map(({ product }) => product.id);
  if (pageProductIds.length > 0) {
    const categoryRows = await database
      .select({
        productId: entityTaxonomies.entityId,
        id: taxonomies.id,
        name: taxonomies.name,
        slug: taxonomies.slug,
      })
      .from(entityTaxonomies)
      .innerJoin(taxonomies, eq(entityTaxonomies.taxonomyId, taxonomies.id))
      .where(
        and(
          eq(entityTaxonomies.entityType, 'product'),
          inArray(entityTaxonomies.entityId, pageProductIds),
          eq(taxonomies.organizationId, organizationId),
          eq(taxonomies.type, 'category'),
        ),
      );
    for (const row of categoryRows) {
      const list = categoriesByProductId.get(row.productId) ?? [];
      list.push({ id: row.id, name: row.name, slug: row.slug });
      categoriesByProductId.set(row.productId, list);
    }
  }
  const reactionCountsByProductId =
    !input.publicOnly && pageProductIds.length > 0
      ? await loadBatchAdminReactionCounts(database, 'product', pageProductIds)
      : null;
  const rows = joinedRows.map(({ product, variant }) => ({
    ...product,
    sku: variant?.sku ?? null,
    itemNumber: variant?.itemNumber ?? null,
    specification: variant?.specification ?? null,
    priceAmount: variant?.priceAmount ?? null,
    currency: variant?.currency ?? 'USD',
    availability: variant?.availability ?? ('available' as const),
    minOrderQuantity: variant?.minOrderQuantity ?? 1,
    mixBatchRule: variant?.mixBatchRule ?? null,
    categories: categoriesByProductId.get(product.id) ?? [],
    ...(reactionCountsByProductId
      ? {
          reactionCounts:
            reactionCountsByProductId.get(product.id) ??
            emptyAdminReactionCounts(),
        }
      : {}),
  }));
  return {
    rows,
    meta: {
      page: input.page,
      pageSize: input.pageSize,
      total,
      hasNext: input.page * input.pageSize < total,
    },
  };
}

function emptySearchResult(input: ProductSearchQuery) {
  return {
    rows: [],
    meta: {
      page: input.page,
      pageSize: input.pageSize,
      total: 0,
      hasNext: false,
    },
  };
}
