import {
  and,
  asc,
  desc,
  eq,
  ilike,
  inArray,
  isNull,
  or,
  sql,
} from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import {
  SHORT_CODE_REGEX,
  arrivalNotifyModeSchema,
  generateShortCode,
  toSafeBase62Slug,
} from '@album-commerce/contracts';
import { z } from 'zod';

import {
  albumItems,
  albums,
  auditLogs,
  entityTaxonomies,
  media,
  productMedia,
  products,
  productVariants,
  recycleBinItems,
  taxonomies,
} from '../db/schema.js';
import type { Database } from '../infra/database.js';
import {
  sendLocalizedError,
  type ApiMessageKey,
} from '../i18n/index.js';
import { executeIdempotentMutation } from '../infra/idempotency.js';
import { enforceRequestRate } from '../infra/request-rate-limit.js';
import { mediaUrl } from './media.js';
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
import { hasPrivateAlbumAccess } from './private-album-shares.js';
import {
  albumNotExpired,
  loadBatchPublicAlbumItemCounts,
  revokeAlbumShareLinks,
  scheduleAlbumExpiration,
} from './album-lifecycle.js';
import { evaluateAndEnqueuePublicArrivals } from './new-arrivals.js';
import {
  emptyAdminReactionCounts,
  loadBatchAdminReactionCounts,
} from './engagement.js';
import {
  collectAlbumMediaIds,
  syncMediaPublicEdgeVisibility,
  type R2PublicEdgeStorageOptions,
} from '../infra/r2-public-media.js';
import { escapeLikePattern, parseUuidParam } from './validation-helpers.js';

const slugSchema = z.string().trim().regex(SHORT_CODE_REGEX);
const albumInputSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    slug: slugSchema.optional(),
    description: z.string().max(20_000).default(''),
    visibility: z
      .enum(['public', 'private'])
      .default('private'),
    coverMediaId: z.uuid().nullable().optional(),
    allowComments: z.boolean().default(true),
    allowDownload: z.boolean().default(false),
    expiresAt: z.iso
      .datetime({ offset: true })
      .transform((value) => new Date(value))
      .nullable()
      .optional(),
  })
  .strict();
export const albumPatchSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    slug: slugSchema.optional(),
    description: z.string().max(20_000).optional(),
    visibility: z.enum(['public', 'private']).optional(),
    coverMediaId: z.uuid().nullable().optional(),
    allowComments: z.boolean().optional(),
    allowDownload: z.boolean().optional(),
    expiresAt: z.iso
      .datetime({ offset: true })
      .transform((value) => new Date(value))
      .nullable()
      .optional(),
  })
  .strict();
const itemSchema = z.object({
  itemType: z.enum(['media', 'product']),
  mediaId: z.uuid().nullable().optional(),
  productId: z.uuid().nullable().optional(),
  caption: z.string().max(500).nullable().optional(),
  sortOrder: z.number().int().nonnegative(),
});

function error(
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

// 统一使用纯 Base62 短码生成唯一相册标识
async function uniqueSlug(
  database: Database,
  requested: string,
  albumId?: string,
): Promise<string> {
  const base = toSafeBase62Slug(requested);
  let candidate = base;
  for (let index = 2; index < 10_000; index += 1) {
    const [existing] = await database
      .select({ id: albums.id })
      .from(albums)
      .where(and(eq(albums.slug, candidate)))
      .limit(1);
    if (!existing || existing.id === albumId) return candidate;
    candidate = generateShortCode(6);
  }
  throw new Error('Unable to allocate a unique album slug');
}

async function assertReadyMedia(
  database: Database,
  id?: string | null,
  organizationId?: string,
): Promise<boolean> {
  if (!id) return true;
  const [row] = await database
    .select({ id: media.id })
    .from(media)
    .where(
      and(
        eq(media.id, id),
        organizationId ? eq(media.organizationId, organizationId) : undefined,
        eq(media.processingStatus, 'ready'),
        eq(media.publicationStatus, 'published'),
        isNull(media.deletedAt),
      ),
    )
    .limit(1);
  return Boolean(row);
}

import { canonicalPublicOrganizationId } from './public-organization.js';

export function mediaDto(row: typeof media.$inferSelect) {
  return {
    id: row.id,
    originalName: row.originalName,
    mimeType: row.mimeType,
    kind: row.kind,
    width: row.width,
    height: row.height,
    urls: {
      original: mediaUrl(row.id, 'original'),
      thumbnail: mediaUrl(row.id, 'thumbnail'),
      medium: mediaUrl(row.id, 'medium'),
    },
  };
}

export async function productDto(
  database: Database,
  product: typeof products.$inferSelect,
) {
  const [
    gallery,
    categoryRows,
    tagRows,
    relatedAlbumRows,
    variantRows,
    brandRows,
  ] = await Promise.all([
    database
      .select({
        media: media,
        sortOrder: productMedia.sortOrder,
        role: productMedia.role,
      })
      .from(productMedia)
      .innerJoin(media, eq(productMedia.mediaId, media.id))
      .where(
        and(
          eq(productMedia.productId, product.id),
          eq(media.organizationId, product.organizationId),
          isNull(media.deletedAt),
          eq(media.publicationStatus, 'published'),
        ),
      )
      .orderBy(asc(productMedia.sortOrder)),
    database
      .select({
        id: taxonomies.id,
        name: taxonomies.name,
        slug: taxonomies.slug,
      })
      .from(entityTaxonomies)
      .innerJoin(taxonomies, eq(entityTaxonomies.taxonomyId, taxonomies.id))
      .where(
        and(
          eq(entityTaxonomies.entityType, 'product'),
          eq(entityTaxonomies.entityId, product.id),
          eq(taxonomies.type, 'category'),
          eq(taxonomies.organizationId, product.organizationId),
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
          eq(taxonomies.organizationId, product.organizationId),
        ),
      ),
    database
      .select({ id: albums.id, title: albums.title, slug: albums.slug })
      .from(albumItems)
      .innerJoin(albums, eq(albumItems.albumId, albums.id))
      .where(
        and(
          eq(albumItems.productId, product.id),
          eq(albums.organizationId, product.organizationId),
          eq(albums.status, 'published'),
          albumNotExpired(),
          eq(albums.visibility, 'public'),
          isNull(albums.deletedAt),
        ),
      ),
    database
      .select()
      .from(productVariants)
      .where(eq(productVariants.productId, product.id))
      .orderBy(asc(productVariants.sortOrder)),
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
              eq(taxonomies.organizationId, product.organizationId),
            ),
          )
      : Promise.resolve([]),
  ]);
  const defaultVariant =
    variantRows.find((row) => row.isDefault) ?? variantRows[0] ?? null;
  return {
    id: product.id,
    name: product.name,
    slug: product.slug,
    summary: product.summary,
    description: product.description,
    specification: defaultVariant?.specification ?? null,
    itemNumber: defaultVariant?.itemNumber ?? null,
    priceAmount: defaultVariant?.priceAmount ?? 0,
    currency: defaultVariant?.currency ?? 'USD',
    availability: defaultVariant?.availability ?? 'in_stock',
    sku: defaultVariant?.sku ?? null,
    brand: brandRows[0] ?? null,
    minOrderQuantity: defaultVariant?.minOrderQuantity ?? 1,
    mixBatchRule: defaultVariant?.mixBatchRule ?? null,
    variants: variantRows,
    status: product.status,
    publicFirstPublishedAt: product.publicFirstPublishedAt ?? null,
    coverMediaId: product.coverMediaId,
    media: gallery.map((row) => ({
      ...mediaDto(row.media),
      sortOrder: row.sortOrder,
      role: row.role,
    })),
    categories: categoryRows,
    tags: tagRows,
    relatedAlbums: relatedAlbumRows,
  };
}

export type AlbumRouteOptions = R2PublicEdgeStorageOptions;

export function registerAlbumRoutes(
  app: FastifyInstance,
  database: Database,
  appOrigin?: string,
  routeOptions: AlbumRouteOptions = {},
): void {
  const syncAlbumPublicMedia = async (
    request: { log: { warn: (obj: unknown, msg: string) => void } },
    organizationId: string,
    albumId: string,
    extraMediaIds: string[] = [],
  ): Promise<void> => {
    if (!routeOptions.storage || !routeOptions.r2PublicWorkerOrigin) return;
    try {
      const currentMediaIds = await collectAlbumMediaIds(
        database,
        organizationId,
        albumId,
      );
      await syncMediaPublicEdgeVisibility({
        database,
        storage: routeOptions.storage,
        organizationId,
        mediaIds: [...currentMediaIds, ...extraMediaIds],
        r2PublicWorkerOrigin: routeOptions.r2PublicWorkerOrigin,
        publicBaseUrl: routeOptions.publicBaseUrl,
        cloudflarePurge: routeOptions.cloudflarePurge,
      });
    } catch (syncError) {
      request.log.warn(
        { err: syncError, albumId },
        'Failed to sync public R2 media prefix for album transition',
      );
    }
  };
  const trustedOrigin = requireTrustedAppOrigin(appOrigin);
  app.get('/api/v1/admin/albums', async (request, reply) => {
    const admin = await requirePermission(
      request,
      reply,
      database,
      'album.read',
    );
    if (!admin) return;
    const query = request.query as { q?: string; status?: string };
    const filters = [
      isNull(albums.deletedAt),
      eq(albums.organizationId, admin.organizationId!),
    ];
    if (
      query.status &&
      ['draft', 'published', 'archived'].includes(query.status)
    ) {
      filters.push(
        eq(albums.status, query.status as 'draft' | 'published' | 'archived'),
      );
    }
    if (query.q?.trim()) {
      const escapedQ = `%${escapeLikePattern(query.q.trim())}%`;
      filters.push(
        or(
          ilike(albums.title, escapedQ),
          ilike(albums.slug, escapedQ),
        )!,
      );
    }
    const albumRows = await database
      .select()
      .from(albums)
      .where(and(...filters))
      .orderBy(desc(albums.updatedAt), desc(albums.createdAt))
      .limit(500);
    const reactionCountsMap = await loadBatchAdminReactionCounts(
      database,
      'album',
      albumRows.map((row) => row.id),
    );
    reply.send({
      data: albumRows.map((album) => ({
        ...album,
        reactionCounts:
          reactionCountsMap.get(album.id) ?? emptyAdminReactionCounts(),
      })),
    });
  });

  app.post('/api/v1/admin/albums', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, trustedOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      database,
      'album.write',
    );
    if (!admin) return;
    const parsed = albumInputSchema.safeParse(request.body);
    if (
      !parsed.success ||
      !(await assertReadyMedia(
        database,
        parsed.data.coverMediaId,
        admin.organizationId!,
      ))
    ) {
      error(reply, 400, 'VALIDATION_ERROR', 'api.albums.invalid', request.id);
      return;
    }
    const input = parsed.data;
    await executeIdempotentMutation({
      database,
      request,
      reply,
      scope: `admin.album.create:${admin.organizationId}`,
      payload: input,
      run: async () => {
        const slug = await uniqueSlug(database, input.slug ?? input.title);
        const created = await database.transaction(async (transaction) => {
          const [row] = await transaction
            .insert(albums)
            .values({
              title: input.title,
              organizationId: admin.organizationId!,
              slug,
              description: input.description,
              visibility: input.visibility,
              coverMediaId: input.coverMediaId,
              allowComments: input.allowComments,
              allowDownload: input.allowDownload,
              expiresAt: input.expiresAt,
            })
            .returning();
          if (!row) return null;
          if (row.expiresAt) {
            await scheduleAlbumExpiration(transaction, {
              albumId: row.id,
              expiresAt: row.expiresAt,
              organizationId: row.organizationId,
            });
          }
          await transaction.insert(auditLogs).values({
            organizationId: admin.organizationId,
            adminUserId: admin.id,
            action: 'album.create',
            targetType: 'album',
            targetId: row.id,
            summary: {},
          });
          return row;
        });
        if (!created) {
          error(reply, 500, 'INTERNAL_ERROR', 'api.albums.notCreated', request.id);
          return null;
        }
        return { statusCode: 201, body: { data: created } };
      },
    });
  });

  app.get('/api/v1/admin/albums/:id', async (request, reply) => {
    const admin = await requirePermission(
      request,
      reply,
      database,
      'album.read',
    );
    if (!admin) return;
    const id = parseUuidParam((request.params as { id?: string }).id);
    if (!id) {
      error(reply, 404, 'NOT_FOUND', 'api.albums.notFound', request.id);
      return;
    }
    const [album] = await database
      .select()
      .from(albums)
      .where(
        and(
          eq(albums.id, id),
          eq(albums.organizationId, admin.organizationId!),
          isNull(albums.deletedAt),
        ),
      )
      .limit(1);
    if (!album) {
      error(reply, 404, 'NOT_FOUND', 'api.albums.notFound', request.id);
      return;
    }
    const items = await database
      .select()
      .from(albumItems)
      .where(eq(albumItems.albumId, id))
      .orderBy(asc(albumItems.sortOrder));
    const detailMediaIds = Array.from(
      new Set([
        ...(album.coverMediaId ? [album.coverMediaId] : []),
        ...items
          .map((item) => item.mediaId)
          .filter((value): value is string => Boolean(value)),
      ]),
    );
    const detailProductIds = Array.from(
      new Set(
        items
          .map((item) => item.productId)
          .filter((value): value is string => Boolean(value)),
      ),
    );
    const [detailMediaRows, detailProductRows] = await Promise.all([
      detailMediaIds.length
        ? database
            .select({
              id: media.id,
              originalName: media.originalName,
              kind: media.kind,
              publicationStatus: media.publicationStatus,
            })
            .from(media)
            .where(inArray(media.id, detailMediaIds))
        : Promise.resolve([]),
      detailProductIds.length
        ? database
            .select({
              id: products.id,
              name: products.name,
              status: products.status,
            })
            .from(products)
            .where(inArray(products.id, detailProductIds))
        : Promise.resolve([]),
    ]);
    const mediaMetaById = new Map(detailMediaRows.map((row) => [row.id, row]));
    const productMetaById = new Map(detailProductRows.map((row) => [row.id, row]));
    const enrichedItems = items.map((item) => {
      const m = item.mediaId ? mediaMetaById.get(item.mediaId) : undefined;
      const p = item.productId ? productMetaById.get(item.productId) : undefined;
      return {
        ...item,
        ...(m
          ? {
              mediaName: m.originalName,
              mediaKind: m.kind,
              mediaPublicationStatus: m.publicationStatus,
            }
          : {}),
        ...(p
          ? {
              productName: p.name,
              productStatus: p.status,
            }
          : {}),
      };
    });
    const coverMeta = album.coverMediaId
      ? mediaMetaById.get(album.coverMediaId)
      : undefined;
    reply.send({
      data: {
        ...album,
        ...(coverMeta ? { coverMediaName: coverMeta.originalName } : {}),
        items: enrichedItems,
      },
    });
  });

  app.patch('/api/v1/admin/albums/:id', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, trustedOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      database,
      'album.write',
    );
    if (!admin) return;
    const id = parseUuidParam((request.params as { id?: string }).id);
    if (!id) {
      error(reply, 404, 'NOT_FOUND', 'api.albums.notFound', request.id);
      return;
    }
    const parsed = albumPatchSchema.safeParse(request.body);
    if (
      !parsed.success ||
      !(await assertReadyMedia(
        database,
        parsed.data.coverMediaId,
        admin.organizationId!,
      ))
    ) {
      error(reply, 400, 'VALIDATION_ERROR', 'api.albums.invalid', request.id);
      return;
    }
    const update: Partial<typeof albums.$inferInsert> = { ...parsed.data };
    if (parsed.data.slug)
      update.slug = await uniqueSlug(database, parsed.data.slug, id);
    const updated = await database.transaction(async (transaction) => {
      const [current] = await transaction
        .select({
          expiresAt: albums.expiresAt,
          coverMediaId: albums.coverMediaId,
        })
        .from(albums)
        .where(
          and(
            eq(albums.id, id),
            eq(albums.organizationId, admin.organizationId!),
            isNull(albums.deletedAt),
          ),
        )
        .for('update');
      if (!current) return null;
      const [row] = await transaction
        .update(albums)
        .set(update)
        .where(
          and(
            eq(albums.id, id),
            eq(albums.organizationId, admin.organizationId!),
            isNull(albums.deletedAt),
          ),
        )
        .returning();
      if (!row) return null;
      if (Object.hasOwn(parsed.data, 'expiresAt')) {
        await scheduleAlbumExpiration(transaction, {
          albumId: row.id,
          expiresAt: row.expiresAt,
          organizationId: row.organizationId,
        });
        const prevExpiresMs = current.expiresAt?.getTime() ?? null;
        const nextExpiresMs = row.expiresAt?.getTime() ?? null;
        if (
          prevExpiresMs !== null &&
          (nextExpiresMs === null || nextExpiresMs > prevExpiresMs)
        ) {
          await revokeAlbumShareLinks(
            transaction,
            admin.organizationId!,
            admin.id,
            row.id,
            'expiration_extended',
          );
        }
      }
      await transaction.insert(auditLogs).values({
        organizationId: admin.organizationId,
        adminUserId: admin.id,
        action: 'album.update',
        targetType: 'album',
        targetId: row.id,
        summary: {},
      });
      if (parsed.data.visibility && parsed.data.visibility !== 'private') {
        await revokeAlbumShareLinks(
          transaction,
          admin.organizationId!,
          admin.id,
          row.id,
          parsed.data.visibility === 'public'
            ? 'visibility_public'
            : 'visibility_changed',
        );
      }
      if (row.status === 'published' && row.visibility === 'public') {
        await evaluateAndEnqueuePublicArrivals(transaction, {
          organizationId: admin.organizationId!,
          albumId: row.id,
          triggerSource: 'album_patch',
        });
      }
      return {
        row,
        previousCoverMediaId: current.coverMediaId,
      };
    });
    if (!updated) {
      error(reply, 404, 'NOT_FOUND', 'api.albums.notFound', request.id);
      return;
    }
    await syncAlbumPublicMedia(
      request,
      admin.organizationId!,
      updated.row.id,
      updated.previousCoverMediaId ? [updated.previousCoverMediaId] : [],
    );
    reply.send({ data: updated.row });
  });

  app.put('/api/v1/admin/albums/:id/items', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, trustedOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      database,
      'album.write',
    );
    if (!admin) return;
    const id = parseUuidParam((request.params as { id?: string }).id);
    if (!id) {
      error(reply, 404, 'NOT_FOUND', 'api.albums.notFound', request.id);
      return;
    }
    const parsed = z.array(itemSchema).max(500).safeParse(request.body);
    if (!parsed.success) {
      error(reply, 400, 'VALIDATION_ERROR', 'api.albums.invalidItems', request.id);
      return;
    }
    const items = parsed.data;
    const mediaIds = items
      .filter((item) => item.itemType === 'media')
      .map((item) => item.mediaId)
      .filter((value): value is string => Boolean(value));
    const productIds = items
      .filter((item) => item.itemType === 'product')
      .map((item) => item.productId)
      .filter((value): value is string => Boolean(value));
    const existingItemRows =
      mediaIds.length > 0 || productIds.length > 0
        ? await database
            .select({
              itemType: albumItems.itemType,
              mediaId: albumItems.mediaId,
              productId: albumItems.productId,
            })
            .from(albumItems)
            .where(eq(albumItems.albumId, id))
        : [];
    const existingMediaSet = new Set(
      existingItemRows
        .filter((row) => row.itemType === 'media' && row.mediaId)
        .map((row) => row.mediaId!),
    );
    const existingProductSet = new Set(
      existingItemRows
        .filter((row) => row.itemType === 'product' && row.productId)
        .map((row) => row.productId!),
    );
    const mediaRows = mediaIds.length
      ? await database
          .select({
            id: media.id,
            publicationStatus: media.publicationStatus,
          })
          .from(media)
          .where(
            and(
              inArray(media.id, mediaIds),
              eq(media.organizationId, admin.organizationId!),
              eq(media.processingStatus, 'ready'),
              isNull(media.deletedAt),
            ),
          )
      : [];
    const productRows = productIds.length
      ? await database
          .select({
            id: products.id,
            status: products.status,
          })
          .from(products)
          .where(
            and(
              inArray(products.id, productIds),
              eq(products.organizationId, admin.organizationId!),
              isNull(products.deletedAt),
            ),
          )
      : [];
    // 新增关联项必须为已上架/已发布；历史已关联项允许保留与排序调整，防止下架商品/素材导致相册保存 400
    const mediaRowsValid =
      mediaRows.length === new Set(mediaIds).size &&
      mediaRows.every(
        (row) =>
          row.publicationStatus === 'published' || existingMediaSet.has(row.id),
      );
    const productRowsValid =
      productRows.length === new Set(productIds).size &&
      productRows.every(
        (row) => row.status === 'published' || existingProductSet.has(row.id),
      );
    if (
      !mediaRowsValid ||
      !productRowsValid ||
      items.some((item) =>
        item.itemType === 'media'
          ? !item.mediaId || item.productId
          : !item.productId || item.mediaId,
      )
    ) {
      error(
        reply,
        400,
        'VALIDATION_ERROR',
        'api.albums.invalidItemRefs',
        request.id,
      );
      return;
    }
    const beforeMediaIds =
      routeOptions.storage && routeOptions.r2PublicWorkerOrigin
        ? await collectAlbumMediaIds(database, admin.organizationId!, id)
        : [];
    await database.transaction(async (transaction) => {
      const [album] = await transaction
        .select({
          id: albums.id,
          status: albums.status,
          visibility: albums.visibility,
        })
        .from(albums)
        .where(
          and(
            eq(albums.id, id),
            eq(albums.organizationId, admin.organizationId!),
            isNull(albums.deletedAt),
          ),
        )
        .limit(1)
        .for('update');
      if (!album) {
        throw new Error('ALBUM_NOT_FOUND');
      }
      await transaction.delete(albumItems).where(eq(albumItems.albumId, id));
      if (items.length) {
        await transaction.insert(albumItems).values(
          items.map((item) => ({
            albumId: id,
            itemType: item.itemType,
            mediaId: item.mediaId ?? null,
            productId: item.productId ?? null,
            caption: item.caption ?? null,
            sortOrder: item.sortOrder,
          })),
        );
      }
      if (
        album.status === 'published' &&
        album.visibility === 'public' &&
        productIds.length > 0
      ) {
        await evaluateAndEnqueuePublicArrivals(transaction, {
          organizationId: admin.organizationId!,
          candidateProductIds: productIds,
          albumId: id,
          triggerSource: 'album_items',
        });
      }
    }).catch((err: unknown) => {
      if (err instanceof Error && err.message === 'ALBUM_NOT_FOUND') {
        error(reply, 404, 'NOT_FOUND', 'api.albums.notFound', request.id);
        return;
      }
      throw err;
    });
    if (reply.sent) return;
    await syncAlbumPublicMedia(request, admin.organizationId!, id, beforeMediaIds);
    reply.send({ data: items });
  });

  const albumActionSchema = approvalOperationSchema.extend({
    notifyMode: arrivalNotifyModeSchema.optional(),
  });

  for (const [action, status] of [
    ['publish', 'published'],
    ['archive', 'archived'],
    ['draft', 'draft'],
  ] as const) {
    app.post(`/api/v1/admin/albums/:id/${action}`, async (request, reply) => {
      if (!assertTrustedOrigin(request, reply, trustedOrigin)) return;
      const admin = await requirePermission(
        request,
        reply,
        database,
        'album.write',
      );
      if (!admin) return;
      const id = parseUuidParam((request.params as { id?: string }).id);
      if (!id) {
        error(reply, 404, 'NOT_FOUND', 'api.albums.notFound', request.id);
        return;
      }
      const operation = albumActionSchema.safeParse(request.body ?? {});
      if (!operation.success) {
        error(
          reply,
          400,
          'VALIDATION_ERROR',
          'api.albums.invalidApprovalOp',
          request.id,
        );
        return;
      }
      if (
        !(await requireApprovedOperation(
          reply,
          database,
          admin,
          `album.${action}`,
          'album',
          id,
          operation.data.approvalId,
        ))
      )
        return;
      const notifyMode = operation.data.notifyMode;
      const [current] = await database
        .select({
          status: albums.status,
          visibility: albums.visibility,
          expiresAt: albums.expiresAt,
        })
        .from(albums)
        .where(
          and(
            eq(albums.id, id),
            eq(albums.organizationId, admin.organizationId!),
            isNull(albums.deletedAt),
          ),
        )
        .limit(1);
      if (!current) {
        error(reply, 404, 'NOT_FOUND', 'api.albums.notFound', request.id);
        return;
      }
      if (
        action === 'publish' &&
        current.expiresAt &&
        current.expiresAt.getTime() <= Date.now()
      ) {
        error(
          reply,
          400,
          'ALBUM_EXPIRED',
          'api.albums.expiredCannotPublish',
          request.id,
        );
        return;
      }
      const updated = await database.transaction(async (transaction) => {
        const [row] = await transaction
          .update(albums)
          .set({
            status,
            publishedAt: status === 'published' ? new Date() : null,
          })
          .where(
            and(
              eq(albums.id, id),
              eq(albums.organizationId, admin.organizationId!),
              isNull(albums.deletedAt),
            ),
          )
          .returning();
        if (!row) return null;
        await scheduleAlbumExpiration(transaction, {
          albumId: row.id,
          expiresAt: status === 'published' ? row.expiresAt : null,
          organizationId: row.organizationId,
        });
        await transaction.insert(auditLogs).values({
          organizationId: admin.organizationId,
          adminUserId: admin.id,
          action: `album.${action}`,
          targetType: 'album',
          targetId: id,
          summary: notifyMode ? { notifyMode } : {},
        });
        if (action === 'archive' || action === 'draft') {
          await revokeAlbumShareLinks(
            transaction,
            admin.organizationId!,
            admin.id,
            id,
            action === 'archive' ? 'album_archived' : 'album_draft',
          );
        }
        let arrivalResult: Awaited<
          ReturnType<typeof evaluateAndEnqueuePublicArrivals>
        > | null = null;
        if (
          action === 'publish' &&
          row.status === 'published' &&
          row.visibility === 'public'
        ) {
          arrivalResult = await evaluateAndEnqueuePublicArrivals(transaction, {
            organizationId: admin.organizationId!,
            albumId: row.id,
            triggerSource: 'album_publish',
            notifyMode,
          });
        }
        return { row, arrivalResult };
      });
      if (!updated) {
        error(reply, 404, 'NOT_FOUND', 'api.albums.notFound', request.id);
        return;
      }
      await syncAlbumPublicMedia(request, admin.organizationId!, id);
      reply.send({
        data: updated.row,
        arrivalNotice: updated.arrivalResult
          ? {
              campaignId: updated.arrivalResult.campaignId,
              windowEndsAt: updated.arrivalResult.windowEndsAt,
              qualifiedCount: updated.arrivalResult.qualifiedProductIds.length,
              silent: updated.arrivalResult.silent,
            }
          : null,
      });
    });
  }

  app.post('/api/v1/admin/albums/:id/restore', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, trustedOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      database,
      'album.write',
    );
    if (!admin) return;
    const id = parseUuidParam((request.params as { id?: string }).id);
    if (!id) {
      error(reply, 404, 'NOT_FOUND', 'api.albums.notFound', request.id);
      return;
    }
    const operation = approvalOperationSchema.safeParse(request.body ?? {});
    if (!operation.success) {
      error(
        reply,
        400,
        'VALIDATION_ERROR',
        'api.albums.invalidApprovalOp',
        request.id,
      );
      return;
    }
    if (
      !(await requireApprovedOperation(
        reply,
        database,
        admin,
        'album.restore',
        'album',
        id,
        operation.data.approvalId,
      ))
    )
      return;
    let updated;
    try {
      updated = await database.transaction(async (transaction) => {
        await transaction.execute(
          sql`select id from recycle_bin_items where organization_id = ${admin.organizationId!} and resource_type = 'album' and resource_id = ${id} for update`,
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
              eq(recycleBinItems.resourceType, 'album'),
              eq(recycleBinItems.resourceId, id),
            ),
          )
          .limit(1);
        if (!recycle) throw new Error('GONE');
        if (recycle.status !== 'trashed' || recycle.purgeAt <= new Date()) {
          throw new Error('EXPIRED');
        }
        const [restored] = await transaction
          .update(albums)
          .set({ status: 'archived', deletedAt: null })
          .where(
            and(
              eq(albums.id, id),
              eq(albums.organizationId, admin.organizationId!),
            ),
          )
          .returning();
        if (!restored) return null;
        await scheduleAlbumExpiration(transaction, {
          albumId: restored.id,
          expiresAt: null,
          organizationId: restored.organizationId,
        });
        await markRecycleBinItemRestored(
          transaction,
          admin.organizationId!,
          'album',
          id,
        );
        await transaction.insert(auditLogs).values({
          organizationId: admin.organizationId,
          adminUserId: admin.id,
          action: 'album.restore',
          targetType: 'album',
          targetId: id,
          summary: {},
        });
        return restored;
      });
    } catch (restoreError) {
      const code = restoreError instanceof Error ? restoreError.message : '';
      if (code === 'GONE' || code === 'EXPIRED' || code === 'PURGED') {
        error(reply, 410, 'GONE', 'api.albums.notRestorable', request.id);
        return;
      }
      throw restoreError;
    }
    if (!updated) {
      error(reply, 404, 'NOT_FOUND', 'api.albums.notFound', request.id);
      return;
    }
    reply.send({ data: updated });
  });

  app.delete('/api/v1/admin/albums/:id', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, trustedOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      database,
      'album.write',
    );
    if (!admin) return;
    const id = parseUuidParam((request.params as { id?: string }).id);
    if (!id) {
      error(reply, 404, 'NOT_FOUND', 'api.albums.notFound', request.id);
      return;
    }
    const operation = approvalOperationSchema.safeParse(request.body ?? {});
    if (!operation.success) {
      error(
        reply,
        400,
        'VALIDATION_ERROR',
        'api.albums.invalidApprovalOp',
        request.id,
      );
      return;
    }
    if (
      !(await requireApprovedOperation(
        reply,
        database,
        admin,
        'album.delete',
        'album',
        id,
        operation.data.approvalId,
      ))
    )
      return;
    const deletedAt = new Date();
    const entitlement = await ensureOrganizationEntitlement(
      database,
      admin.organizationId!,
    );
    const purgeAt = purgeAtFrom(deletedAt, entitlement.recycleRetentionDays);
    const updated = await database.transaction(async (transaction) => {
      const [current] = await transaction
        .select({
          status: albums.status,
          title: albums.title,
          slug: albums.slug,
          visibility: albums.visibility,
        })
        .from(albums)
        .where(
          and(
            eq(albums.id, id),
            eq(albums.organizationId, admin.organizationId!),
            isNull(albums.deletedAt),
          ),
        )
        .limit(1);
      if (!current) return null;
      const [archived] = await transaction
        .update(albums)
        .set({ status: 'archived', deletedAt })
        .where(
          and(
            eq(albums.id, id),
            eq(albums.organizationId, admin.organizationId!),
            isNull(albums.deletedAt),
          ),
        )
        .returning();
      if (!archived) return null;
      await createRecycleBinItem(transaction, {
        organizationId: admin.organizationId!,
        resourceType: 'album',
        resourceId: id,
        deletedAt,
        purgeAt,
        deletedBy: admin.id,
        originalState: {
          status: current.status,
          title: current.title,
          slug: current.slug,
          visibility: current.visibility,
        },
      });
      await transaction.insert(auditLogs).values({
        organizationId: admin.organizationId,
        adminUserId: admin.id,
        action: 'album.delete',
        targetType: 'album',
        targetId: id,
        summary: { purgeAt, recycleBin: true },
      });
      await revokeAlbumShareLinks(
        transaction,
        admin.organizationId!,
        admin.id,
        id,
        'album_deleted',
      );
      return archived;
    });
    if (!updated) {
      error(reply, 404, 'NOT_FOUND', 'api.albums.notFound', request.id);
      return;
    }
    await syncAlbumPublicMedia(request, admin.organizationId!, id);
    reply.send({ data: { ok: true, purgeAt } });
  });

  app.get('/api/v1/public/albums/:slug', async (request, reply) => {
    const slug = (request.params as { slug?: string }).slug ?? '';
    const organizationId = await canonicalPublicOrganizationId(database);
    const [album] = await database
      .select()
      .from(albums)
      .where(
        and(
          eq(albums.slug, slug),
          organizationId
            ? eq(albums.organizationId, organizationId)
            : undefined,
          eq(albums.status, 'published'),
          albumNotExpired(),
          isNull(albums.deletedAt),
        ),
      )
      .limit(1);
    if (
      !album ||
      (album.visibility !== 'public' &&
        !(await hasPrivateAlbumAccess(database, request, album.id)))
    ) {
      error(reply, 404, 'NOT_FOUND', 'api.albums.notFound', request.id);
      return;
    }
    const rows = await database
      .select()
      .from(albumItems)
      .where(eq(albumItems.albumId, album.id))
      .orderBy(asc(albumItems.sortOrder));
    const mediaIds = Array.from(
      new Set(
        [...rows.map((row) => row.mediaId), album.coverMediaId].filter(
          (value): value is string => Boolean(value),
        ),
      ),
    );
    const mediaRows = mediaIds.length
      ? await database
          .select()
          .from(media)
          .where(
            and(
              inArray(media.id, mediaIds),
              eq(media.organizationId, album.organizationId),
              eq(media.processingStatus, 'ready'),
              isNull(media.deletedAt),
              eq(media.publicationStatus, 'published'),
            ),
          )
      : [];
    const productIds = rows
      .map((row) => row.productId)
      .filter((value): value is string => Boolean(value));
    const productRows = productIds.length
      ? await database
          .select()
          .from(products)
          .where(
            and(
              inArray(products.id, productIds),
              eq(products.organizationId, album.organizationId),
              eq(products.status, 'published'),
              isNull(products.deletedAt),
            ),
          )
      : [];
    const mediaMap = new Map(mediaRows.map((row) => [row.id, row]));
    const productMap = new Map(productRows.map((row) => [row.id, row]));
    const visibleItems = [];
    for (const row of rows) {
      if (row.itemType === 'media' && row.mediaId) {
        const image = mediaMap.get(row.mediaId);
        if (image)
          visibleItems.push({
            itemType: 'media' as const,
            sortOrder: row.sortOrder,
            caption: row.caption,
            media: mediaDto(image),
          });
      } else if (row.itemType === 'product' && row.productId) {
        const product = productMap.get(row.productId);
        if (product)
          visibleItems.push({
            itemType: 'product' as const,
            sortOrder: row.sortOrder,
            caption: row.caption,
            product: await productDto(database, product),
          });
      }
    }

    const cover = album.coverMediaId
      ? mediaMap.get(album.coverMediaId)
      : undefined;
    reply.send({
      data: {
        id: album.id,
        title: album.title,
        slug: album.slug,
        description: album.description,
        privateShare: album.visibility !== 'public',
        allowComments: album.visibility === 'public' && album.allowComments,
        allowDownload: album.visibility === 'public' && album.allowDownload,
        cover: cover ? mediaDto(cover) : null,
        items: visibleItems,
      },
    });
  });

  app.get('/api/v1/public/albums', async (_request, reply) => {
    const organizationId = await canonicalPublicOrganizationId(database);
    const rows = await database
      .select()
      .from(albums)
      .where(
        and(
          eq(albums.status, 'published'),
          albumNotExpired(),
          eq(albums.visibility, 'public'),
          organizationId
            ? eq(albums.organizationId, organizationId)
            : undefined,
          isNull(albums.deletedAt),
        ),
      )
      // 优先展示最新发布/创建的相册，并确保 publishedAt 为空的存量记录排在末尾
      .orderBy(sql`${albums.publishedAt} DESC NULLS LAST`, desc(albums.createdAt))
      .limit(200);
    const coverIds = rows
      .map((row) => row.coverMediaId)
      .filter((value): value is string => Boolean(value));
    const coverRows = coverIds.length
      ? await database
          .select()
          .from(media)
          .where(
            and(
              inArray(media.id, coverIds),
              organizationId
                ? eq(media.organizationId, organizationId)
                : undefined,
              eq(media.processingStatus, 'ready'),
              isNull(media.deletedAt),
              eq(media.publicationStatus, 'published'),
            ),
          )
      : [];
    const coverMap = new Map(coverRows.map((row) => [row.id, row]));
    const countsByAlbumId = await loadBatchPublicAlbumItemCounts(
      database,
      rows.map((row) => row.id),
    );
    reply.send({
      data: rows.map((row) => {
        const counts = countsByAlbumId.get(row.id) ?? {
          productCount: 0,
          mediaCount: 0,
        };
        return {
          id: row.id,
          title: row.title,
          slug: row.slug,
          description: row.description,
          privateShare: false,
          productCount: counts.productCount,
          mediaCount: counts.mediaCount,
          cover: row.coverMediaId
            ? coverMap.get(row.coverMediaId)
              ? mediaDto(coverMap.get(row.coverMediaId)!)
              : null
            : null,
        };
      }),
    });
  });

  app.get('/api/v1/public/categories', async (_request, reply) => {
    const organizationId = await canonicalPublicOrganizationId(database);
    if (!organizationId) {
      reply.send({ data: [] });
      return;
    }

    const rows = await database
      .select({
        id: taxonomies.id,
        name: taxonomies.name,
        slug: taxonomies.slug,
        coverMediaId: media.id,
      })
      .from(taxonomies)
      .innerJoin(
        entityTaxonomies,
        and(
          eq(entityTaxonomies.taxonomyId, taxonomies.id),
          eq(entityTaxonomies.entityType, 'product'),
        ),
      )
      .innerJoin(products, eq(products.id, entityTaxonomies.entityId))
      .innerJoin(albumItems, eq(albumItems.productId, products.id))
      .innerJoin(albums, eq(albums.id, albumItems.albumId))
      .leftJoin(
        media,
        and(
          eq(media.id, products.coverMediaId),
          eq(media.organizationId, organizationId),
          eq(media.kind, 'image'),
          eq(media.processingStatus, 'ready'),
          eq(media.publicationStatus, 'published'),
          isNull(media.deletedAt),
        ),
      )
      .where(
        and(
          eq(taxonomies.organizationId, organizationId),
          eq(taxonomies.type, 'category'),
          eq(products.organizationId, organizationId),
          eq(products.status, 'published'),
          isNull(products.deletedAt),
          eq(albums.organizationId, organizationId),
          eq(albums.status, 'published'),
          albumNotExpired(),
          eq(albums.visibility, 'public'),
          isNull(albums.deletedAt),
        ),
      )
      .orderBy(asc(taxonomies.name), asc(products.name));

    const categoryMap = new Map<
      string,
      { id: string; name: string; slug: string; imageUrl: string | null }
    >();
    for (const row of rows) {
      const existing = categoryMap.get(row.id);
      if (!existing) {
        categoryMap.set(row.id, {
          id: row.id,
          name: row.name,
          slug: row.slug,
          imageUrl: row.coverMediaId
            ? mediaUrl(row.coverMediaId, 'thumbnail')
            : null,
        });
      } else if (!existing.imageUrl && row.coverMediaId) {
        existing.imageUrl = mediaUrl(row.coverMediaId, 'thumbnail');
      }
    }

    reply.send({
      data: Array.from(categoryMap.values()),
    });
  });

  app.get('/api/v1/public/products', async (request, reply) => {
    // 公共搜款兼顾移动 CGNAT 共享出口 IP，采用宽松突发保护 + 边缘缓存头，避免误杀正常访客
    if (
      !enforceRequestRate(
        request,
        reply,
        'public-product-search',
        300,
        60_000,
      )
    ) {
      return;
    }
    const parsed = productSearchQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      error(
        reply,
        400,
        'VALIDATION_ERROR',
        'api.products.invalidSearch',
        request.id,
      );
      return;
    }
    const organizationId = await canonicalPublicOrganizationId(database);
    if (!organizationId) {
      reply.send({
        data: {
          items: [],
          meta: {
            page: parsed.data.page,
            pageSize: parsed.data.pageSize,
            total: 0,
            hasNext: false,
          },
        },
      });
      return;
    }
    const result = await searchProducts(database, organizationId, {
      ...parsed.data,
      status: 'published',
      publicOnly: true,
    });
    const items = await Promise.all(
      result.rows.map((product) => productDto(database, product)),
    );
    reply
      .header('cache-control', 'public, max-age=15, stale-while-revalidate=30')
      .send({ data: { items, meta: result.meta } });
  });

  app.get('/api/v1/public/products/:slug', async (request, reply) => {
    const slug = (request.params as { slug?: string }).slug ?? '';
    const organizationId = await canonicalPublicOrganizationId(database);
    const productsForAlbums = await database
      .select({
        product: products,
        albumId: albums.id,
        visibility: albums.visibility,
      })
      .from(products)
      .innerJoin(albumItems, eq(albumItems.productId, products.id))
      .innerJoin(albums, eq(albumItems.albumId, albums.id))
      .where(
        and(
          eq(products.slug, slug),
          organizationId
            ? eq(products.organizationId, organizationId)
            : undefined,
          eq(products.organizationId, albums.organizationId),
          eq(products.status, 'published'),
          isNull(products.deletedAt),
          eq(albums.status, 'published'),
          albumNotExpired(),
          isNull(albums.deletedAt),
        ),
      )
      .limit(50);
    let accessibleProduct: (typeof productsForAlbums)[number] | undefined;
    for (const candidate of productsForAlbums) {
      if (
        candidate.visibility === 'public' ||
        (await hasPrivateAlbumAccess(database, request, candidate.albumId))
      ) {
        accessibleProduct = candidate;
        break;
      }
    }
    if (!accessibleProduct) {
      error(reply, 404, 'NOT_FOUND', 'api.products.notFound', request.id);
      return;
    }
    reply.send({ data: await productDto(database, accessibleProduct.product) });
  });

}
