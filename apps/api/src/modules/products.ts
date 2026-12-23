import { and, asc, desc, eq, ilike, inArray, isNull, or, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import {
  SHORT_CODE_REGEX,
  arrivalNotifyModeSchema,
  generateShortCode,
  toSafeBase62Slug,
} from '@album-commerce/contracts';
import { z } from 'zod';

import {
  auditLogs,
  entityTaxonomies,
  media,
  productMedia,
  productVariants,
  products,
  recycleBinItems,
  taxonomies,
} from '../db/schema.js';
import type { Database } from '../infra/database.js';
import { sendLocalizedError, type ApiMessageKey } from '../i18n/index.js';
import { executeIdempotentMutation } from '../infra/idempotency.js';
import { findOrCreateOrganizationTaxonomy } from '../infra/taxonomy.js';
import {
  approvalOperationSchema,
  assertTrustedOrigin,
  requireApprovedOperation,
  requirePermission,
  requireTrustedAppOrigin,
} from './auth.js';
import {
  createRecycleBinItem,
  ensureOrganizationEntitlement,
  markRecycleBinItemRestored,
  purgeAtFrom,
} from './storage-lifecycle.js';
import { productSearchQuerySchema, searchProducts } from './product-search.js';
import {
  evaluateAndEnqueuePublicArrivals,
  findPubliclyVisibleProductIds,
} from './new-arrivals.js';
import {
  emptyAdminReactionCounts,
  loadBatchAdminReactionCounts,
} from './engagement.js';
import {
  collectProductMediaIds,
  syncMediaPublicEdgeVisibility,
  type R2PublicEdgeStorageOptions,
} from '../infra/r2-public-media.js';
import {
  escapeLikePattern,
  isDatabaseErrorCode,
  parseUuidParam,
} from './validation-helpers.js';

export type ProductRouteOptions = R2PublicEdgeStorageOptions;

const statusValues = ['draft', 'published', 'archived'] as const;
const productInputSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    slug: z.string().trim().regex(SHORT_CODE_REGEX).optional(),
    summary: z.string().max(500).nullable().optional(),
    description: z.string().max(20_000).default(''),
    specification: z.string().max(20_000).nullable().optional(),
    itemNumber: z.string().max(100).nullable().optional(),
    priceAmount: z.number().int().nonnegative().nullable().optional(),
    currency: z.string().regex(/^[A-Z]{3}$/),
    availability: z
      .enum(['available', 'limited', 'out_of_stock', 'contact_for_price'])
      .default('available'),
    sku: z.string().max(100).nullable().optional(),
    brandId: z.uuid().nullable().optional(),
    minOrderQuantity: z.number().int().positive().max(1_000_000).default(1),
    mixBatchRule: z.string().max(1_000).nullable().optional(),
    variants: z
      .array(
        z
          .object({
            name: z.string().trim().min(1).max(200),
            sku: z.string().trim().min(1).max(100),
            itemNumber: z.string().max(100).nullable().optional(),
            specification: z.string().max(20_000).nullable().optional(),
            priceAmount: z.number().int().nonnegative().nullable().optional(),
            currency: z
              .string()
              .regex(/^[A-Z]{3}$/)
              .optional(),
            availability: z
              .enum([
                'available',
                'limited',
                'out_of_stock',
                'contact_for_price',
              ])
              .default('available'),
            minOrderQuantity: z
              .number()
              .int()
              .positive()
              .max(1_000_000)
              .default(1),
            mixBatchRule: z.string().max(1_000).nullable().optional(),
          })
          .strict(),
      )
      .max(50)
      .optional(),
    coverMediaId: z.uuid().nullable().optional(),
    mediaIds: z.array(z.uuid()).max(100).optional(),
    categoryIds: z.array(z.uuid()).max(50).optional(),
    tagIds: z.array(z.uuid()).max(50).optional(),
  })
  .strict();
export const productPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    slug: z.string().trim().regex(SHORT_CODE_REGEX).optional(),
    summary: z.string().max(500).nullable().optional(),
    description: z.string().max(20_000).optional(),
    specification: z.string().max(20_000).nullable().optional(),
    itemNumber: z.string().max(100).nullable().optional(),
    priceAmount: z.number().int().nonnegative().nullable().optional(),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .optional(),
    availability: z
      .enum(['available', 'limited', 'out_of_stock', 'contact_for_price'])
      .optional(),
    sku: z.string().max(100).nullable().optional(),
    brandId: z.uuid().nullable().optional(),
    minOrderQuantity: z.number().int().positive().max(1_000_000).optional(),
    mixBatchRule: z.string().max(1_000).nullable().optional(),
    variants: z
      .array(
        z
          .object({
            name: z.string().trim().min(1).max(200),
            sku: z.string().trim().min(1).max(100),
            itemNumber: z.string().max(100).nullable().optional(),
            specification: z.string().max(20_000).nullable().optional(),
            priceAmount: z.number().int().nonnegative().nullable().optional(),
            currency: z
              .string()
              .regex(/^[A-Z]{3}$/)
              .optional(),
            availability: z
              .enum([
                'available',
                'limited',
                'out_of_stock',
                'contact_for_price',
              ])
              .optional(),
            minOrderQuantity: z
              .number()
              .int()
              .positive()
              .max(1_000_000)
              .optional(),
            mixBatchRule: z.string().max(1_000).nullable().optional(),
          })
          .strict(),
      )
      .max(50)
      .optional(),
    coverMediaId: z.uuid().nullable().optional(),
    mediaIds: z.array(z.uuid()).max(100).optional(),
    categoryIds: z.array(z.uuid()).max(50).optional(),
    tagIds: z.array(z.uuid()).max(50).optional(),
  })
  .strict();

const categoryInputSchema = z.object({
  name: z.string().trim().min(1).max(100),
  slug: z.string().trim().regex(SHORT_CODE_REGEX).optional(),
});
const batchProductStatusSchema = z
  .object({
    productIds: z.array(z.uuid()).min(1).max(100),
    status: z.enum(['draft', 'published']),
    notifyMode: arrivalNotifyModeSchema.optional(),
  })
  .strict();

// 使用纯 Base62 短码生成品牌与商品标识
function sendError(
  reply: { code: (status: number) => { send: (body: unknown) => void } },
  status: number,
  code: string,
  messageKey: ApiMessageKey,
  requestId: string,
): void {
  sendLocalizedError(reply as Parameters<typeof sendLocalizedError>[0], {
    status,
    code,
    messageKey,
    requestId,
  });
}

async function assertBrandId(
  database: Database,
  brandId: string | null | undefined,
  organizationId: string,
): Promise<boolean> {
  if (!brandId) return true;
  const [brand] = await database
    .select({ id: taxonomies.id })
    .from(taxonomies)
    .where(
      and(
        eq(taxonomies.id, brandId),
        eq(taxonomies.type, 'brand'),
        eq(taxonomies.organizationId, organizationId),
      ),
    )
    .limit(1);
  return Boolean(brand);
}

async function uniqueBrandSlug(
  database: Database,
  requested: string,
  organizationId: string,
): Promise<string> {
  const base = toSafeBase62Slug(requested);
  let candidate = base;
  for (let index = 2; index < 10_000; index += 1) {
    const [existing] = await database
      .select({ id: taxonomies.id })
      .from(taxonomies)
      .where(
        and(
          eq(taxonomies.organizationId, organizationId),
          eq(taxonomies.type, 'brand'),
          eq(taxonomies.slug, candidate),
        ),
      )
      .limit(1);
    if (!existing) return candidate;
    candidate = generateShortCode(6);
  }
  throw new Error('Unable to allocate a unique brand slug');
}

/** 分配全库唯一的商品短路径 slug（可选排除当前商品 ID 与已软删记录）。 */
export async function allocateUniqueProductSlug(
  database: Pick<Database, 'select'>,
  requested: string,
  options: { productId?: string; excludeDeleted?: boolean } = {},
): Promise<string> {
  const base = toSafeBase62Slug(requested);
  let candidate = base;
  for (let index = 2; index < 10_000; index += 1) {
    const [existing] = await database
      .select({ id: products.id })
      .from(products)
      .where(
        options.excludeDeleted
          ? and(eq(products.slug, candidate), isNull(products.deletedAt))
          : eq(products.slug, candidate),
      )
      .limit(1);
    if (!existing || existing.id === options.productId) return candidate;
    candidate = generateShortCode(6);
  }
  throw new Error('Unable to allocate a unique product slug');
}

function uniqueSlug(
  database: Database,
  requested: string,
  productId?: string,
): Promise<string> {
  return allocateUniqueProductSlug(database, requested, {
    productId,
    excludeDeleted: false,
  });
}

async function assertMediaIds(
  database: Database,
  ids: string[],
  organizationId: string,
): Promise<boolean> {
  if (!ids.length) return true;
  const rows = await database
    .select({ id: media.id })
    .from(media)
    .where(
      and(
        inArray(media.id, ids),
        eq(media.organizationId, organizationId),
        isNull(media.deletedAt),
        eq(media.processingStatus, 'ready'),
      ),
    );
  return rows.length === new Set(ids).size;
}

async function assertRelationIds(
  database: Database,
  taxonomyType: 'category' | 'tag',
  ids: string[],
  organizationId: string,
): Promise<boolean> {
  if (!ids.length) return true;
  const rows = await database
    .select({ id: taxonomies.id })
    .from(taxonomies)
    .where(
      and(
        inArray(taxonomies.id, ids),
        eq(taxonomies.type, taxonomyType),
        eq(taxonomies.organizationId, organizationId),
      ),
    );
  return rows.length === new Set(ids).size;
}

async function replaceProductRelations(
  transaction: Parameters<Parameters<Database['transaction']>[0]>[0],
  productId: string,
  mediaIds?: string[],
  categoryIds?: string[],
  tagIds?: string[],
  coverMediaId?: string | null,
): Promise<void> {
  if (mediaIds !== undefined) {
    await transaction
      .delete(productMedia)
      .where(eq(productMedia.productId, productId));
    if (mediaIds.length) {
      await transaction.insert(productMedia).values(
        mediaIds.map((mediaId, index) => ({
          productId,
          mediaId,
          sortOrder: index,
          role:
            coverMediaId === mediaId
              ? ('cover' as const)
              : ('gallery' as const),
        })),
      );
    }
  }
  if (categoryIds !== undefined) {
    await transaction
      .delete(entityTaxonomies)
      .where(
        and(
          eq(entityTaxonomies.entityType, 'product'),
          eq(entityTaxonomies.entityId, productId),
          inArray(
            entityTaxonomies.taxonomyId,
            transaction
              .select({ id: taxonomies.id })
              .from(taxonomies)
              .where(eq(taxonomies.type, 'category')),
          ),
        ),
      );
    if (categoryIds.length) {
      await transaction
        .insert(entityTaxonomies)
        .values(
          categoryIds.map((taxonomyId) => ({
            entityType: 'product' as const,
            entityId: productId,
            taxonomyId,
          })),
        )
        .onConflictDoNothing();
    }
  }
  if (tagIds !== undefined) {
    await transaction
      .delete(entityTaxonomies)
      .where(
        and(
          eq(entityTaxonomies.entityType, 'product'),
          eq(entityTaxonomies.entityId, productId),
          inArray(
            entityTaxonomies.taxonomyId,
            transaction
              .select({ id: taxonomies.id })
              .from(taxonomies)
              .where(eq(taxonomies.type, 'tag')),
          ),
        ),
      );
    if (tagIds.length) {
      await transaction
        .insert(entityTaxonomies)
        .values(
          tagIds.map((taxonomyId) => ({
            entityType: 'product' as const,
            entityId: productId,
            taxonomyId,
          })),
        )
        .onConflictDoNothing();
    }
  }
}

type ProductVariantInput = {
  name: string;
  sku: string;
  itemNumber?: string | null;
  specification?: string | null;
  priceAmount?: number | null;
  currency?: string;
  availability?: 'available' | 'limited' | 'out_of_stock' | 'contact_for_price';
  minOrderQuantity?: number;
  mixBatchRule?: string | null;
};

async function replaceProductVariants(
  transaction: Parameters<Parameters<Database['transaction']>[0]>[0],
  productId: string,
  variants: ProductVariantInput[] | undefined,
  defaultCurrency: string,
): Promise<void> {
  if (variants === undefined) return;
  await transaction
    .delete(productVariants)
    .where(eq(productVariants.productId, productId));
  if (!variants.length) return;
  await transaction.insert(productVariants).values(
    variants.map((variant, index) => ({
      productId,
      name: variant.name,
      sku: variant.sku,
      itemNumber: variant.itemNumber ?? null,
      specification: variant.specification ?? null,
      priceAmount: variant.priceAmount ?? null,
      currency: variant.currency ?? defaultCurrency,
      availability: variant.availability ?? 'available',
      minOrderQuantity: variant.minOrderQuantity ?? 1,
      mixBatchRule: variant.mixBatchRule ?? null,
      isDefault: index === 0,
      sortOrder: index,
    })),
  );
}

export function registerProductRoutes(
  app: FastifyInstance,
  database: Database,
  appOrigin?: string,
  routeOptions: ProductRouteOptions = {},
): void {
  const syncProductPublicMedia = async (
    request: { log: { warn: (obj: unknown, msg: string) => void } },
    organizationId: string,
    productIds: string[],
    extraMediaIds: string[] = [],
  ): Promise<void> => {
    if (!routeOptions.storage || !routeOptions.r2PublicWorkerOrigin) return;
    try {
      const currentMediaIds = await collectProductMediaIds(
        database,
        organizationId,
        productIds,
      );
      const merged = Array.from(new Set([...currentMediaIds, ...extraMediaIds]));
      if (!merged.length) return;
      await syncMediaPublicEdgeVisibility({
        database,
        storage: routeOptions.storage,
        organizationId,
        mediaIds: merged,
        r2PublicWorkerOrigin: routeOptions.r2PublicWorkerOrigin,
        publicBaseUrl: routeOptions.publicBaseUrl,
        cloudflarePurge: routeOptions.cloudflarePurge,
      });
    } catch (syncError) {
      request.log.warn(
        { err: syncError, productIds },
        'Failed to sync public R2 media prefix for product transition',
      );
    }
  };

  const trustedOrigin = requireTrustedAppOrigin(appOrigin);
  app.get('/api/v1/admin/products', async (request, reply) => {
    const admin = await requirePermission(
      request,
      reply,
      database,
      'product.read',
    );
    if (!admin) return;
    const query = request.query as { q?: string; status?: string };
    const status =
      query.status &&
      statusValues.includes(query.status as (typeof statusValues)[number])
        ? (query.status as (typeof statusValues)[number])
        : undefined;
    const filters = [
      isNull(products.deletedAt),
      eq(products.organizationId, admin.organizationId!),
    ];
    if (status) filters.push(eq(products.status, status));
    if (query.q?.trim()) {
      const escapedQ = `%${escapeLikePattern(query.q.trim())}%`;
      filters.push(
        or(
          ilike(products.name, escapedQ),
          ilike(productVariants.sku, escapedQ),
        )!,
      );
    }
    const rows = await database
      .select({
        product: products,
        defaultVariant: productVariants,
      })
      .from(products)
      .leftJoin(
        productVariants,
        and(
          eq(productVariants.productId, products.id),
          eq(productVariants.isDefault, true),
        ),
      )
      .where(and(...filters))
      .limit(500);
    const reactionCountsMap = await loadBatchAdminReactionCounts(
      database,
      'product',
      rows.map(({ product }) => product.id),
    );
    reply.send({
      data: rows.map(({ product, defaultVariant }) => ({
        ...product,
        specification: defaultVariant?.specification ?? null,
        itemNumber: defaultVariant?.itemNumber ?? null,
        priceAmount: defaultVariant?.priceAmount ?? 0,
        currency: defaultVariant?.currency ?? 'USD',
        availability: defaultVariant?.availability ?? 'available',
        sku: defaultVariant?.sku ?? null,
        minOrderQuantity: defaultVariant?.minOrderQuantity ?? 1,
        mixBatchRule: defaultVariant?.mixBatchRule ?? null,
        reactionCounts:
          reactionCountsMap.get(product.id) ?? emptyAdminReactionCounts(),
      })),
    });
  });

  app.get('/api/v1/admin/products/search', async (request, reply) => {
    const admin = await requirePermission(
      request,
      reply,
      database,
      'product.read',
    );
    if (!admin) return;
    const parsed = productSearchQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      sendError(
        reply,
        400,
        'VALIDATION_ERROR',
        'api.products.invalidSearch',
        request.id,
      );
      return;
    }
    const result = await searchProducts(
      database,
      admin.organizationId!,
      parsed.data,
    );
    reply.send({ data: { items: result.rows, meta: result.meta } });
  });

  app.post('/api/v1/admin/products', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, trustedOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      database,
      'product.write',
    );
    if (!admin) return;
    const parsed = productInputSchema.safeParse(request.body);
    if (!parsed.success) {
      sendError(reply, 400, 'VALIDATION_ERROR', 'api.products.invalid', request.id);
      return;
    }
    const input = parsed.data;
    const mediaIds = input.mediaIds ?? [];
    if (
      !(await assertMediaIds(database, mediaIds, admin.organizationId!)) ||
      !(await assertRelationIds(
        database,
        'category',
        input.categoryIds ?? [],
        admin.organizationId!,
      )) ||
      !(await assertRelationIds(
        database,
        'tag',
        input.tagIds ?? [],
        admin.organizationId!,
      )) ||
      !(await assertBrandId(database, input.brandId, admin.organizationId!)) ||
      (input.coverMediaId && !mediaIds.includes(input.coverMediaId))
    ) {
      sendError(
        reply,
        400,
        'VALIDATION_ERROR',
        'api.products.invalidMediaRefs',
        request.id,
      );
      return;
    }
    await executeIdempotentMutation({
      database,
      request,
      reply,
      scope: `admin.product.create:${admin.organizationId}`,
      payload: input,
      run: async () => {
        const slug = await uniqueSlug(database, input.slug ?? input.name);
        const [created] = await database
          .transaction(async (transaction) => {
            const [product] = await transaction
              .insert(products)
              .values({
                organizationId: admin.organizationId!,
                name: input.name,
                slug,
                summary: input.summary,
                description: input.description,
                brandId: input.brandId,
                coverMediaId: input.coverMediaId,
              })
              .returning();
            if (!product) return [];
            await replaceProductRelations(
              transaction,
              product.id,
              mediaIds,
              input.categoryIds,
              input.tagIds,
              input.coverMediaId,
            );
            const variantsToCreate =
              input.variants && input.variants.length > 0
                ? input.variants
                : [
                    {
                      name: 'Default',
                      sku: input.sku?.trim() || `SKU-${slug}`,
                      itemNumber: input.itemNumber ?? null,
                      specification: input.specification ?? null,
                      priceAmount: input.priceAmount ?? null,
                      currency: input.currency,
                      availability: input.availability,
                      minOrderQuantity: input.minOrderQuantity,
                      mixBatchRule: input.mixBatchRule ?? null,
                    },
                  ];
            await replaceProductVariants(
              transaction,
              product.id,
              variantsToCreate,
              input.currency,
            );
            return [product];
          })
          .catch((err) => {
            if (isDatabaseErrorCode(err, '23505')) {
              return ['CONFLICT' as const];
            }
            throw err;
          });
        if (created === 'CONFLICT') {
          sendError(reply, 409, 'CONFLICT', 'api.products.skuOrSlugConflict', request.id);
          return null;
        }
        if (!created) {
          sendError(
            reply,
            500,
            'INTERNAL_ERROR',
            'api.products.notCreated',
            request.id,
          );
          return null;
        }
        await database.insert(auditLogs).values({
          organizationId: admin.organizationId,
          adminUserId: admin.id,
          action: 'product.create',
          targetType: 'product',
          targetId: created.id,
          summary: {},
        });
        return { statusCode: 201, body: { data: created } };
      },
    });
  });

  app.get('/api/v1/admin/products/:id', async (request, reply) => {
    const admin = await requirePermission(
      request,
      reply,
      database,
      'product.read',
    );
    if (!admin) return;
    const id = parseUuidParam((request.params as { id?: string }).id);
    if (!id) {
      sendError(reply, 404, 'NOT_FOUND', 'api.products.notFound', request.id);
      return;
    }
    const [product] = await database
      .select()
      .from(products)
      .where(
        and(
          eq(products.id, id),
          eq(products.organizationId, admin.organizationId!),
        ),
      )
      .limit(1);
    if (!product || product.deletedAt) {
      sendError(reply, 404, 'NOT_FOUND', 'api.products.notFound', request.id);
      return;
    }
    const [mediaRows, categoryRows, tagRows, variantRows, brandRows] =
      await Promise.all([
        database
          .select()
          .from(productMedia)
          .innerJoin(media, eq(productMedia.mediaId, media.id))
          .where(
            and(
              eq(productMedia.productId, product.id),
              eq(media.organizationId, admin.organizationId!),
            ),
          ),
        database
          .select({
            id: taxonomies.id,
            name: taxonomies.name,
            slug: taxonomies.slug,
          })
          .from(entityTaxonomies)
          .innerJoin(
            taxonomies,
            eq(entityTaxonomies.taxonomyId, taxonomies.id),
          )
          .where(
            and(
              eq(entityTaxonomies.entityType, 'product'),
              eq(entityTaxonomies.entityId, product.id),
              eq(taxonomies.type, 'category'),
              eq(taxonomies.organizationId, admin.organizationId!),
            ),
          ),
        database
          .select({ id: taxonomies.id, name: taxonomies.name, slug: taxonomies.slug })
          .from(entityTaxonomies)
          .innerJoin(taxonomies, eq(entityTaxonomies.taxonomyId, taxonomies.id))
          .where(
            and(
              eq(entityTaxonomies.entityType, 'product'),
              eq(entityTaxonomies.entityId, product.id),
              eq(taxonomies.type, 'tag'),
              eq(taxonomies.organizationId, admin.organizationId!),
            ),
          ),
        database
          .select()
          .from(productVariants)
          .where(eq(productVariants.productId, product.id))
          .orderBy(productVariants.sortOrder),
        product.brandId
          ? database
              .select({
                id: taxonomies.id,
                name: taxonomies.name,
                slug: taxonomies.slug,
              })
              .from(taxonomies)
              .where(
                and(
                  eq(taxonomies.id, product.brandId),
                  eq(taxonomies.type, 'brand'),
                  eq(taxonomies.organizationId, admin.organizationId!),
                ),
              )
          : Promise.resolve([]),
      ]);
    const defaultVariant =
      variantRows.find((row) => row.isDefault) ?? variantRows[0] ?? null;
    reply.send({
      data: {
        ...product,
        specification: defaultVariant?.specification ?? null,
        itemNumber: defaultVariant?.itemNumber ?? null,
        priceAmount: defaultVariant?.priceAmount ?? 0,
        currency: defaultVariant?.currency ?? 'USD',
        availability: defaultVariant?.availability ?? 'available',
        sku: defaultVariant?.sku ?? null,
        minOrderQuantity: defaultVariant?.minOrderQuantity ?? 1,
        mixBatchRule: defaultVariant?.mixBatchRule ?? null,
        media: mediaRows,
        categories: categoryRows,
        tags: tagRows,
        brand: brandRows[0] ?? null,
        variants: variantRows,
      },
    });
  });

  app.patch('/api/v1/admin/products/:id', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, trustedOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      database,
      'product.write',
    );
    if (!admin) return;
    const id = parseUuidParam((request.params as { id?: string }).id);
    if (!id) {
      sendError(reply, 404, 'NOT_FOUND', 'api.products.notFound', request.id);
      return;
    }
    const parsed = productPatchSchema.safeParse(request.body);
    if (!parsed.success) {
      sendError(reply, 400, 'VALIDATION_ERROR', 'api.products.invalid', request.id);
      return;
    }
    const input = parsed.data;
    const {
      mediaIds,
      categoryIds,
      tagIds,
      variants,
      specification,
      itemNumber,
      priceAmount,
      currency,
      availability,
      sku,
      minOrderQuantity,
      mixBatchRule,
      ...productFields
    } = input;
    if (
      mediaIds &&
      !(await assertMediaIds(database, mediaIds, admin.organizationId!))
    ) {
      sendError(
        reply,
        400,
        'VALIDATION_ERROR',
        'api.products.invalidMediaRefs',
        request.id,
      );
      return;
    }
    if (
      (categoryIds &&
        !(await assertRelationIds(
          database,
          'category',
          categoryIds,
          admin.organizationId!,
        ))) ||
      (tagIds &&
        !(await assertRelationIds(
          database,
          'tag',
          tagIds,
          admin.organizationId!,
        )))
    ) {
      sendError(
        reply,
        400,
        'VALIDATION_ERROR',
        'api.products.invalidTaxonomyRefs',
        request.id,
      );
      return;
    }
    if (
      !(await assertBrandId(database, input.brandId, admin.organizationId!))
    ) {
      sendError(
        reply,
        400,
        'VALIDATION_ERROR',
        'api.products.invalidBrandRef',
        request.id,
      );
      return;
    }
    const coverInGallery = input.coverMediaId
      ? mediaIds
        ? mediaIds.includes(input.coverMediaId)
        : Boolean(
            await database
              .select({ mediaId: productMedia.mediaId })
              .from(productMedia)
              .innerJoin(media, eq(productMedia.mediaId, media.id))
              .where(
                and(
                  eq(productMedia.productId, id),
                  eq(productMedia.mediaId, input.coverMediaId),
                  eq(media.organizationId, admin.organizationId!),
                ),
              )
              .limit(1)
              .then((rows) => rows[0]),
          )
      : true;
    if (!coverInGallery) {
      sendError(
        reply,
        400,
        'VALIDATION_ERROR',
        'api.products.coverNotInGallery',
        request.id,
      );
      return;
    }
    const update: Partial<typeof products.$inferInsert> = productFields;
    if (input.slug)
      update.slug = await uniqueSlug(database, input.slug, id);
    const beforeMediaIds =
      routeOptions.storage && routeOptions.r2PublicWorkerOrigin
        ? await collectProductMediaIds(database, admin.organizationId!, [id])
        : [];
    const [updated] = await database.transaction(async (transaction) => {
      const [product] = await transaction
        .update(products)
        .set(update)
        .where(
          and(
            eq(products.id, id),
            eq(products.organizationId, admin.organizationId!),
          ),
        )
        .returning();
      if (!product) return [];
      await replaceProductRelations(
        transaction,
        id,
        mediaIds,
        categoryIds,
        tagIds,
        input.coverMediaId,
      );
      if (variants !== undefined) {
        await replaceProductVariants(
          transaction,
          id,
          variants,
          currency ?? 'USD',
        );
      } else {
        const defaultVariantUpdate: Partial<typeof productVariants.$inferInsert> = {};
        if (specification !== undefined)
          defaultVariantUpdate.specification = specification;
        if (itemNumber !== undefined)
          defaultVariantUpdate.itemNumber = itemNumber;
        if (priceAmount !== undefined)
          defaultVariantUpdate.priceAmount = priceAmount;
        if (currency !== undefined) defaultVariantUpdate.currency = currency;
        if (availability !== undefined)
          defaultVariantUpdate.availability = availability;
        if (sku !== undefined && sku !== null) defaultVariantUpdate.sku = sku;
        if (minOrderQuantity !== undefined)
          defaultVariantUpdate.minOrderQuantity = minOrderQuantity;
        if (mixBatchRule !== undefined)
          defaultVariantUpdate.mixBatchRule = mixBatchRule;
        if (Object.keys(defaultVariantUpdate).length > 0) {
          const [existingDefault] = await transaction
            .select({ id: productVariants.id })
            .from(productVariants)
            .where(
              and(
                eq(productVariants.productId, id),
                eq(productVariants.isDefault, true),
              ),
            )
            .limit(1);
          if (existingDefault) {
            await transaction
              .update(productVariants)
              .set({ ...defaultVariantUpdate, updatedAt: new Date() })
              .where(eq(productVariants.id, existingDefault.id));
          } else {
            await transaction.insert(productVariants).values({
              productId: id,
              name: 'Default',
              sku: sku?.trim() || `SKU-${product.slug}`,
              itemNumber: itemNumber ?? null,
              specification: specification ?? null,
              priceAmount: priceAmount ?? null,
              currency: currency ?? 'USD',
              availability: availability ?? 'available',
              minOrderQuantity: minOrderQuantity ?? 1,
              mixBatchRule: mixBatchRule ?? null,
              isDefault: true,
              sortOrder: 0,
            });
          }
        }
      }
      return [product];
    }).catch((err) => {
      if (isDatabaseErrorCode(err, '23505')) {
        return ['CONFLICT' as const];
      }
      throw err;
    });
    if (updated === 'CONFLICT') {
      sendError(reply, 409, 'CONFLICT', 'api.products.skuOrSlugConflict', request.id);
      return;
    }
    if (!updated) {
      sendError(reply, 404, 'NOT_FOUND', 'api.products.notFound', request.id);
      return;
    }
    await database.insert(auditLogs).values({
      organizationId: admin.organizationId,
      adminUserId: admin.id,
      action: 'product.update',
      targetType: 'product',
      targetId: updated.id,
      summary: {},
    });
    await syncProductPublicMedia(
      request,
      admin.organizationId!,
      [updated.id],
      beforeMediaIds,
    );
    reply.send({ data: updated });
  });

  app.post('/api/v1/admin/products/batch-status', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, trustedOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      database,
      'product.write',
    );
    if (!admin) return;
    if (admin.role !== 'owner' && admin.role !== 'admin') {
      sendError(
        reply,
        403,
        'FORBIDDEN',
        'api.products.bulkPublishForbidden',
        request.id,
      );
      return;
    }
    const parsed = batchProductStatusSchema.safeParse(request.body);
    if (
      !parsed.success ||
      new Set(parsed.data?.productIds ?? []).size !==
        parsed.data?.productIds.length
    ) {
      sendError(
        reply,
        400,
        'VALIDATION_ERROR',
        'api.products.invalidBatch',
        request.id,
      );
      return;
    }
    const { productIds, status, notifyMode } = parsed.data;
    const updated = await database.transaction(async (transaction) => {
      const rows = await transaction
        .select()
        .from(products)
        .where(
          and(
            inArray(products.id, productIds),
            eq(products.organizationId, admin.organizationId!),
            isNull(products.deletedAt),
          ),
        )
        .for('update');
      if (rows.length !== productIds.length) return null;
      if (rows.some((row) => row.status === 'archived')) {
        return { error: 'archived' as const };
      }
      const now = new Date();
      const changed = await transaction
        .update(products)
        .set({
          status,
          updatedAt: now,
          ...(status === 'published'
            ? {
                firstPublishedAt: sql`COALESCE(${products.firstPublishedAt}, ${now.toISOString()}::timestamptz)`,
              }
            : {}),
        })
        .where(
          and(
            inArray(products.id, productIds),
            eq(products.organizationId, admin.organizationId!),
            isNull(products.deletedAt),
          ),
        )
        .returning();
      let arrivalResult: Awaited<
        ReturnType<typeof evaluateAndEnqueuePublicArrivals>
      > | null = null;
      let publiclyVisibleCount = 0;
      if (status === 'published' && changed.length) {
        arrivalResult = await evaluateAndEnqueuePublicArrivals(transaction, {
          organizationId: admin.organizationId!,
          candidateProductIds: changed.map((product) => product.id),
          triggerSource: 'batch_status',
          notifyMode,
          now,
        });
        const visibleSet = await findPubliclyVisibleProductIds(
          transaction,
          admin.organizationId!,
          changed.map((product) => product.id),
        );
        publiclyVisibleCount = visibleSet.size;
      }
      await transaction.insert(auditLogs).values(
        changed.map((product) => ({
          organizationId: admin.organizationId!,
          adminUserId: admin.id,
          action:
            status === 'published' ? 'product.publish' : 'product.unpublish',
          targetType: 'product' as const,
          targetId: product.id,
          summary: {
            source: 'batch',
            ...(notifyMode ? { notifyMode } : {}),
          },
          createdAt: now,
        })),
      );
      return { changed, arrivalResult, publiclyVisibleCount };
    });
    if (!updated) {
      sendError(
        reply,
        404,
        'NOT_FOUND',
        'api.products.batchNotFound',
        request.id,
      );
      return;
    }
    if ('error' in updated) {
      sendError(
        reply,
        409,
        'INVALID_STATE',
        'api.products.restoreBeforeStatusChange',
        request.id,
      );
      return;
    }
    await syncProductPublicMedia(
      request,
      admin.organizationId!,
      updated.changed.map((item) => item.id),
    );
    reply.send({
      data: updated.changed,
      arrivalNotice: updated.arrivalResult
        ? {
            campaignId: updated.arrivalResult.campaignId,
            windowEndsAt: updated.arrivalResult.windowEndsAt,
            qualifiedCount: updated.arrivalResult.qualifiedProductIds.length,
            publiclyVisibleCount: updated.publiclyVisibleCount,
            silent: updated.arrivalResult.silent,
          }
        : null,
    });
  });

  const actionOperationSchema = approvalOperationSchema.extend({
    notifyMode: arrivalNotifyModeSchema.optional(),
  });

  for (const [action, status] of [
    ['publish', 'published'],
    ['archive', 'archived'],
    ['draft', 'draft'],
  ] as const) {
    app.post(`/api/v1/admin/products/:id/${action}`, async (request, reply) => {
      if (!assertTrustedOrigin(request, reply, trustedOrigin)) return;
      const admin = await requirePermission(
        request,
        reply,
        database,
        'product.write',
      );
      if (!admin) return;
      const id = parseUuidParam((request.params as { id?: string }).id);
      if (!id) {
        sendError(reply, 404, 'NOT_FOUND', 'api.products.notFound', request.id);
        return;
      }
      const operation = actionOperationSchema.safeParse(request.body ?? {});
      if (!operation.success) {
        sendError(
          reply,
          400,
          'VALIDATION_ERROR',
          'api.products.invalidApprovalOp',
          request.id,
        );
        return;
      }
      if (
        !(await requireApprovedOperation(
          reply,
          database,
          admin,
          `product.${action}`,
          'product',
          id,
          operation.data.approvalId,
        ))
      )
        return;
      const notifyMode = operation.data.notifyMode;
      const updated = await database.transaction(async (transaction) => {
        const [current] = await transaction
          .select()
          .from(products)
          .where(
            and(
              eq(products.id, id),
              eq(products.organizationId, admin.organizationId!),
              isNull(products.deletedAt),
            ),
          )
          .limit(1)
          .for('update');
        if (!current) return null;
        const firstPublication =
          status === 'published' &&
          current.status === 'draft' &&
          current.firstPublishedAt === null;
        const now = new Date();
        const [row] = await transaction
          .update(products)
          .set({
            status,
            firstPublishedAt: firstPublication ? now : current.firstPublishedAt,
            updatedAt: now,
          })
          .where(eq(products.id, id))
          .returning();
        if (!row) return null;
        let arrivalResult: Awaited<
          ReturnType<typeof evaluateAndEnqueuePublicArrivals>
        > | null = null;
        let publiclyVisible = false;
        if (status === 'published') {
          arrivalResult = await evaluateAndEnqueuePublicArrivals(transaction, {
            organizationId: current.organizationId,
            candidateProductIds: [current.id],
            triggerSource: 'product_publish',
            notifyMode,
            now,
          });
          const visibleSet = await findPubliclyVisibleProductIds(
            transaction,
            current.organizationId,
            [current.id],
          );
          publiclyVisible = visibleSet.has(current.id);
        }
        return { row, arrivalResult, publiclyVisible };
      });
      if (!updated) {
        sendError(reply, 404, 'NOT_FOUND', 'api.products.notFound', request.id);
        return;
      }
      await database.insert(auditLogs).values({
        organizationId: admin.organizationId,
        adminUserId: admin.id,
        action: `product.${action}`,
        targetType: 'product',
        targetId: id,
        summary: notifyMode ? { notifyMode } : {},
      });
      await syncProductPublicMedia(request, admin.organizationId!, [id]);
      reply.send({
        data: updated.row,
        arrivalNotice: updated.arrivalResult
          ? {
              campaignId: updated.arrivalResult.campaignId,
              windowEndsAt: updated.arrivalResult.windowEndsAt,
              qualifiedCount: updated.arrivalResult.qualifiedProductIds.length,
              publiclyVisible: updated.publiclyVisible,
              silent: updated.arrivalResult.silent,
            }
          : null,
      });
    });
  }

  app.post('/api/v1/admin/products/:id/restore', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, trustedOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      database,
      'product.write',
    );
    if (!admin) return;
    const id = parseUuidParam((request.params as { id?: string }).id);
    if (!id) {
      sendError(reply, 404, 'NOT_FOUND', 'api.products.notFound', request.id);
      return;
    }
    const operation = approvalOperationSchema.safeParse(request.body ?? {});
    if (!operation.success) {
      sendError(
        reply,
        400,
        'VALIDATION_ERROR',
        'api.products.invalidApprovalOp',
        request.id,
      );
      return;
    }
    if (
      !(await requireApprovedOperation(
        reply,
        database,
        admin,
        'product.restore',
        'product',
        id,
        operation.data.approvalId,
      ))
    )
      return;
    const [archived] = await database
      .update(products)
      .set({ status: 'published', updatedAt: new Date() })
      .where(
        and(
          eq(products.id, id),
          eq(products.organizationId, admin.organizationId!),
          eq(products.status, 'archived'),
          isNull(products.deletedAt),
        ),
      )
      .returning();
    if (archived) {
      await database.insert(auditLogs).values({
        organizationId: admin.organizationId,
        adminUserId: admin.id,
        action: 'product.restore',
        targetType: 'product',
        targetId: id,
        summary: { restoredFrom: 'archived' },
      });
      reply.send({ data: archived });
      return;
    }
    let updated;
    try {
      updated = await database.transaction(async (transaction) => {
        await transaction.execute(
          sql`select id from recycle_bin_items where organization_id = ${admin.organizationId!} and resource_type = 'product' and resource_id = ${id} for update`,
        );
        const [recycle] = await transaction
          .select({
            originalState: recycleBinItems.originalState,
            status: recycleBinItems.status,
            purgeAt: recycleBinItems.purgeAt,
          })
          .from(recycleBinItems)
          .where(
            and(
              eq(recycleBinItems.organizationId, admin.organizationId!),
              eq(recycleBinItems.resourceType, 'product'),
              eq(recycleBinItems.resourceId, id),
            ),
          )
          .limit(1);
        if (!recycle) throw new Error('GONE');
        if (recycle.status !== 'trashed' || recycle.purgeAt <= new Date()) {
          throw new Error('EXPIRED');
        }
        const [restored] = await transaction
          .update(products)
          .set({ status: 'archived', deletedAt: null })
          .where(
            and(
              eq(products.id, id),
              eq(products.organizationId, admin.organizationId!),
            ),
          )
          .returning();
        if (!restored) return null;
        await markRecycleBinItemRestored(
          transaction,
          admin.organizationId!,
          'product',
          id,
        );
        await transaction.insert(auditLogs).values({
          organizationId: admin.organizationId,
          adminUserId: admin.id,
          action: 'product.restore',
          targetType: 'product',
          targetId: id,
          summary: {},
        });
        return restored;
      });
    } catch (restoreError) {
      const code = restoreError instanceof Error ? restoreError.message : '';
      if (code === 'GONE' || code === 'EXPIRED' || code === 'PURGED') {
        sendError(
          reply,
          410,
          'GONE',
          'api.products.notRestorable',
          request.id,
        );
        return;
      }
      throw restoreError;
    }
    if (!updated) {
      sendError(reply, 404, 'NOT_FOUND', 'api.products.notFound', request.id);
      return;
    }
    reply.send({ data: updated });
  });

  app.delete('/api/v1/admin/products/:id', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, trustedOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      database,
      'product.write',
    );
    if (!admin) return;
    const id = parseUuidParam((request.params as { id?: string }).id);
    if (!id) {
      sendError(reply, 404, 'NOT_FOUND', 'api.products.notFound', request.id);
      return;
    }
    const operation = approvalOperationSchema.safeParse(request.body ?? {});
    if (!operation.success) {
      sendError(
        reply,
        400,
        'VALIDATION_ERROR',
        'api.products.invalidApprovalOp',
        request.id,
      );
      return;
    }
    if (
      !(await requireApprovedOperation(
        reply,
        database,
        admin,
        'product.delete',
        'product',
        id,
        operation.data.approvalId,
      ))
    )
      return;
    const beforeMediaIds =
      routeOptions.storage && routeOptions.r2PublicWorkerOrigin
        ? await collectProductMediaIds(database, admin.organizationId!, [id])
        : [];
    const deletedAt = new Date();
    const entitlement = await ensureOrganizationEntitlement(
      database,
      admin.organizationId!,
    );
    const purgeAt = purgeAtFrom(deletedAt, entitlement.recycleRetentionDays);
    const updated = await database.transaction(async (transaction) => {
      const [current] = await transaction
        .select({
          status: products.status,
          name: products.name,
          slug: products.slug,
          coverMediaId: products.coverMediaId,
        })
        .from(products)
        .where(
          and(
            eq(products.id, id),
            eq(products.organizationId, admin.organizationId!),
            isNull(products.deletedAt),
          ),
        )
        .limit(1);
      if (!current) return null;
      const [variant] = await transaction
        .select({
          priceAmount: productVariants.priceAmount,
          currency: productVariants.currency,
        })
        .from(productVariants)
        .where(eq(productVariants.productId, id))
        .orderBy(desc(productVariants.isDefault), asc(productVariants.sortOrder))
        .limit(1);
      const [deleted] = await transaction
        .update(products)
        .set({ status: 'archived', deletedAt })
        .where(
          and(
            eq(products.id, id),
            eq(products.organizationId, admin.organizationId!),
            isNull(products.deletedAt),
          ),
        )
        .returning();
      if (!deleted) return null;
      await createRecycleBinItem(transaction, {
        organizationId: admin.organizationId!,
        resourceType: 'product',
        resourceId: id,
        deletedAt,
        purgeAt,
        deletedBy: admin.id,
        originalState: {
          status: current.status,
          name: current.name,
          slug: current.slug,
          coverMediaId: current.coverMediaId,
          priceAmount: variant?.priceAmount ?? null,
          currency: variant?.currency ?? 'CNY',
          deletedByName: admin.displayName || admin.email,
        },
      });
      await transaction.insert(auditLogs).values({
        organizationId: admin.organizationId,
        adminUserId: admin.id,
        action: 'product.delete',
        targetType: 'product',
        targetId: id,
        summary: { purgeAt, recycleBin: true },
      });
      return deleted;
    });
    if (!updated) {
      sendError(reply, 404, 'NOT_FOUND', 'api.products.notFound', request.id);
      return;
    }
    await syncProductPublicMedia(
      request,
      admin.organizationId!,
      [id],
      beforeMediaIds,
    );
    reply.send({ data: { ok: true, purgeAt } });
  });

  app.get('/api/v1/admin/brands', async (request, reply) => {
    const admin = await requirePermission(
      request,
      reply,
      database,
      'product.read',
    );
    if (!admin) return;
    reply.send({
      data: await database
        .select()
        .from(taxonomies)
        .where(
          and(
            eq(taxonomies.organizationId, admin.organizationId!),
            eq(taxonomies.type, 'brand'),
          ),
        )
        .orderBy(taxonomies.name)
        .limit(100),
    });
  });
  app.post('/api/v1/admin/brands', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, trustedOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      database,
      'product.write',
    );
    if (!admin) return;
    const parsed = categoryInputSchema.safeParse(request.body);
    if (!parsed.success) {
      sendError(reply, 400, 'VALIDATION_ERROR', 'api.products.invalidBrand', request.id);
      return;
    }
    await executeIdempotentMutation({
      database,
      request,
      reply,
      scope: `admin.brand.create:${admin.organizationId}`,
      payload: parsed.data,
      run: async () => {
        const result = await findOrCreateOrganizationTaxonomy({
          database,
          organizationId: admin.organizationId!,
          type: 'brand',
          name: parsed.data.name,
          slug: await uniqueBrandSlug(
            database,
            parsed.data.slug ?? parsed.data.name,
            admin.organizationId!,
          ),
        });
        return {
          statusCode: result.created ? 201 : 200,
          body: { data: result.record },
        };
      },
    });
  });

  app.get('/api/v1/admin/categories', async (request, reply) => {
    const admin = await requirePermission(
      request,
      reply,
      database,
      'product.read',
    );
    if (!admin) return;
    reply.send({
      data: await database
        .select()
        .from(taxonomies)
        .where(
          and(
            eq(taxonomies.organizationId, admin.organizationId!),
            eq(taxonomies.type, 'category'),
          ),
        )
        .limit(100),
    });
  });
  app.post('/api/v1/admin/categories', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, trustedOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      database,
      'product.write',
    );
    if (!admin) return;
    const parsed = categoryInputSchema.safeParse(request.body);
    if (!parsed.success) {
      sendError(reply, 400, 'VALIDATION_ERROR', 'api.products.invalidCategory', request.id);
      return;
    }
    await executeIdempotentMutation({
      database,
      request,
      reply,
      scope: `admin.category.create:${admin.organizationId}`,
      payload: parsed.data,
      run: async () => {
        const result = await findOrCreateOrganizationTaxonomy({
          database,
          organizationId: admin.organizationId!,
          type: 'category',
          name: parsed.data.name,
          slug: parsed.data.slug ?? toSafeBase62Slug(parsed.data.name),
        });
        return {
          statusCode: result.created ? 201 : 200,
          body: { data: result.record },
        };
      },
    });
  });
  app.get('/api/v1/admin/tags', async (request, reply) => {
    const admin = await requirePermission(
      request,
      reply,
      database,
      'product.read',
    );
    if (!admin) return;
    reply.send({
      data: await database
        .select()
        .from(taxonomies)
        .where(
          and(
            eq(taxonomies.organizationId, admin.organizationId!),
            eq(taxonomies.type, 'tag'),
          ),
        )
        .limit(100),
    });
  });
  app.post('/api/v1/admin/tags', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, trustedOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      database,
      'product.write',
    );
    if (!admin) return;
    const parsed = categoryInputSchema.safeParse(request.body);
    if (!parsed.success) {
      sendError(reply, 400, 'VALIDATION_ERROR', 'api.products.invalidTag', request.id);
      return;
    }
    await executeIdempotentMutation({
      database,
      request,
      reply,
      scope: `admin.tag.create:${admin.organizationId}`,
      payload: parsed.data,
      run: async () => {
        const result = await findOrCreateOrganizationTaxonomy({
          database,
          organizationId: admin.organizationId!,
          type: 'tag',
          name: parsed.data.name,
          slug: parsed.data.slug ?? toSafeBase62Slug(parsed.data.name),
        });
        return {
          statusCode: result.created ? 201 : 200,
          body: { data: result.record },
        };
      },
    });
  });
}
