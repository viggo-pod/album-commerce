import { randomUUID } from 'node:crypto';

import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import {
  albumItems,
  albums,
  auditLogs,
  batchJobs,
  entityTaxonomies,
  media,
  productMedia,
  productVariants,
  products,
} from '../db/schema.js';
import type { Database } from '../infra/database.js';
import {
  sendLocalizedError,
  type ApiMessageKey,
} from '../i18n/index.js';
import type { TaskQueue, TaskRecord } from '../infra/task-queue.js';
import { assertTrustedOrigin, requirePermission, requireTrustedAppOrigin } from './auth.js';
import { evaluateAndEnqueuePublicArrivals } from './new-arrivals.js';
import { allocateUniqueProductSlug } from './products.js';
import { parseUuidParam } from './validation-helpers.js';

const copyInputSchema = z
  .object({ name: z.string().trim().min(1).max(200).optional() })
  .strict();
const pricePreviewSchema = z
  .object({
    productIds: z.array(z.uuid()).min(1).max(100),
    mode: z.enum(['percent', 'amount']),
    value: z.number().finite(),
    idempotencyKey: z.string().trim().min(1).max(200).optional(),
  })
  .strict()
  .superRefine((value, context) => {
    const limit = value.mode === 'percent' ? 1_000 : 1_000_000_000;
    if (
      value.value < (value.mode === 'percent' ? -100 : -limit) ||
      value.value > limit
    ) {
      context.addIssue({
        code: 'custom',
        message: 'Price adjustment is outside the allowed range',
        path: ['value'],
      });
    }
  });
const autoLinkSchema = z
  .object({ mediaIds: z.array(z.uuid()).min(1).max(100) })
  .strict();
const syncSchema = z
  .object({
    productIds: z.array(z.uuid()).min(1).max(100),
    albumIds: z.array(z.uuid()).min(1).max(100),
    idempotencyKey: z.string().trim().min(1).max(200),
  })
  .strict();

type PriceChange = {
  productId: string;
  variantId: string | null;
  beforeAmount: number;
  afterAmount: number;
  currency: string;
};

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

function adjustedPrice(
  amount: number,
  mode: 'percent' | 'amount',
  value: number,
): number {
  const next = mode === 'percent' ? amount * (1 + value / 100) : amount + value;
  return Math.max(0, Math.round(next));
}

type PriceBatchPayload = {
  adjustment: { mode: 'percent' | 'amount'; value: number };
};

type PriceBatchResult = {
  changes: PriceChange[];
};

type SerializedPriceBatch = {
  id: string;
  organizationId: string;
  status: string;
  idempotencyKey: string;
  adjustment: { mode: 'percent' | 'amount'; value: number };
  changes: PriceChange[];
  createdAt: Date;
  updatedAt: Date;
};

function serializePriceBatch(
  row: typeof batchJobs.$inferSelect,
): SerializedPriceBatch {
  const payload = (row.payload ?? {}) as Partial<PriceBatchPayload>;
  const result = (row.result ?? {}) as Partial<PriceBatchResult>;
  return {
    id: row.id,
    organizationId: row.organizationId,
    status: row.status,
    idempotencyKey: row.idempotencyKey,
    adjustment: payload.adjustment ?? { mode: 'percent', value: 0 },
    changes: result.changes ?? [],
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

type CatalogSyncPayload = {
  productIds: string[];
  albumIds: string[];
  totalCount: number;
};

type CatalogSyncResult = {
  completedCount: number;
};

function serializeCatalogSyncJob(row: typeof batchJobs.$inferSelect) {
  const payload = (row.payload ?? {}) as Partial<CatalogSyncPayload>;
  const result = (row.result ?? {}) as Partial<CatalogSyncResult>;
  return {
    id: row.id,
    organizationId: row.organizationId,
    status: row.status,
    idempotencyKey: row.idempotencyKey,
    taskId: row.taskId,
    productIds: payload.productIds ?? [],
    albumIds: payload.albumIds ?? [],
    totalCount: payload.totalCount ?? 0,
    completedCount: result.completedCount ?? 0,
    error: row.error,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

async function createPricePreview(
  database: Database,
  organizationId: string,
  productIds: string[],
  mode: 'percent' | 'amount',
  value: number,
  idempotencyKey: string,
): Promise<SerializedPriceBatch> {
  const existing = await database
    .select()
    .from(batchJobs)
    .where(
      and(
        eq(batchJobs.organizationId, organizationId),
        eq(batchJobs.jobType, 'price_change'),
        eq(batchJobs.idempotencyKey, idempotencyKey),
      ),
    )
    .limit(1);
  if (existing[0]) return serializePriceBatch(existing[0]);

  const selected = await database
    .select({ id: products.id })
    .from(products)
    .where(
      and(
        eq(products.organizationId, organizationId),
        inArray(products.id, productIds),
        isNull(products.deletedAt),
      ),
    );
  if (selected.length !== new Set(productIds).size) {
    throw new Error('One or more products were not found');
  }
  const variants = await database
    .select()
    .from(productVariants)
    .where(inArray(productVariants.productId, productIds));
  const changes: PriceChange[] = [];
  for (const variant of variants) {
    if (variant.priceAmount !== null) {
      changes.push({
        productId: variant.productId,
        variantId: variant.id,
        beforeAmount: variant.priceAmount,
        afterAmount: adjustedPrice(variant.priceAmount, mode, value),
        currency: variant.currency,
      });
    }
  }
  const [created] = await database
    .insert(batchJobs)
    .values({
      organizationId,
      jobType: 'price_change',
      status: 'preview',
      idempotencyKey,
      payload: { adjustment: { mode, value } },
      result: { changes },
    })
    .returning();
  if (!created) throw new Error('Price preview was not created');
  return serializePriceBatch(created);
}

async function applyPriceBatch(
  database: Database,
  organizationId: string,
  batchId: string,
): Promise<{
  batch: SerializedPriceBatch;
  changed: boolean;
}> {
  return database.transaction(async (transaction) => {
    const [batch] = await transaction
      .select()
      .from(batchJobs)
      .where(
        and(
          eq(batchJobs.id, batchId),
          eq(batchJobs.organizationId, organizationId),
          eq(batchJobs.jobType, 'price_change'),
        ),
      )
      .limit(1)
      .for('update');
    if (!batch) throw new Error('NOT_FOUND');
    if (batch.status === 'applied') {
      return { batch: serializePriceBatch(batch), changed: false };
    }
    if (batch.status === 'rolled_back') throw new Error('PRICE_BATCH_CLOSED');
    const result = (batch.result ?? {}) as Partial<PriceBatchResult>;
    const changes = result.changes ?? [];
    for (const change of changes) {
      if (change.variantId) {
        const [current] = await transaction
          .select({ priceAmount: productVariants.priceAmount })
          .from(productVariants)
          .where(
            and(
              eq(productVariants.id, change.variantId),
              eq(productVariants.productId, change.productId),
            ),
          )
          .limit(1);
        if (current?.priceAmount !== change.beforeAmount) {
          throw new Error('PRICE_CHANGED');
        }
        await transaction
          .update(productVariants)
          .set({ priceAmount: change.afterAmount, updatedAt: new Date() })
          .where(eq(productVariants.id, change.variantId));
      }
    }
    const [updated] = await transaction
      .update(batchJobs)
      .set({ status: 'applied', updatedAt: new Date() })
      .where(eq(batchJobs.id, batch.id))
      .returning();
    if (!updated) throw new Error('Price batch update failed');
    return { batch: serializePriceBatch(updated), changed: true };
  });
}

async function rollbackPriceBatch(
  database: Database,
  organizationId: string,
  batchId: string,
): Promise<{
  batch: SerializedPriceBatch;
  changed: boolean;
}> {
  return database.transaction(async (transaction) => {
    const [batch] = await transaction
      .select()
      .from(batchJobs)
      .where(
        and(
          eq(batchJobs.id, batchId),
          eq(batchJobs.organizationId, organizationId),
          eq(batchJobs.jobType, 'price_change'),
        ),
      )
      .limit(1)
      .for('update');
    if (!batch) throw new Error('NOT_FOUND');
    if (batch.status === 'rolled_back') {
      return { batch: serializePriceBatch(batch), changed: false };
    }
    if (batch.status !== 'applied') throw new Error('PRICE_BATCH_NOT_APPLIED');
    const result = (batch.result ?? {}) as Partial<PriceBatchResult>;
    const changes = result.changes ?? [];
    for (const change of changes) {
      if (change.variantId) {
        await transaction
          .update(productVariants)
          .set({ priceAmount: change.beforeAmount, updatedAt: new Date() })
          .where(
            and(
              eq(productVariants.id, change.variantId),
              eq(productVariants.productId, change.productId),
            ),
          );
      }
    }
    const [updated] = await transaction
      .update(batchJobs)
      .set({ status: 'rolled_back', updatedAt: new Date() })
      .where(eq(batchJobs.id, batch.id))
      .returning();
    if (!updated) throw new Error('Price batch update failed');
    return { batch: serializePriceBatch(updated), changed: true };
  });
}

function filenameParts(filename: string): string[] {
  return filename
    .replace(/\.[a-z0-9]+$/i, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function matchesProduct(
  parts: string[],
  sku: string | null,
  itemNumber: string | null,
): boolean {
  return [sku, itemNumber]
    .filter((value): value is string => Boolean(value))
    .some((value) => {
      const codeParts = value
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter(Boolean);
      if (codeParts.join('').length < 2 || codeParts.length > parts.length)
        return false;
      return parts.some((_, start) =>
        codeParts.every((part, index) => parts[start + index] === part),
      );
    });
}

async function copyProduct(
  database: Database,
  organizationId: string,
  adminUserId: string,
  sourceId: string,
  requestedName: string | undefined,
) {
  const [source] = await database
    .select()
    .from(products)
    .where(
      and(
        eq(products.id, sourceId),
        eq(products.organizationId, organizationId),
        isNull(products.deletedAt),
      ),
    )
    .limit(1);
  if (!source) throw new Error('NOT_FOUND');
  const [mediaRows, taxonomyRows, variantRows] = await Promise.all([
    database
      .select()
      .from(productMedia)
      .where(eq(productMedia.productId, source.id))
      .orderBy(asc(productMedia.sortOrder)),
    database
      .select({ taxonomyId: entityTaxonomies.taxonomyId })
      .from(entityTaxonomies)
      .where(
        and(
          eq(entityTaxonomies.entityType, 'product'),
          eq(entityTaxonomies.entityId, source.id),
        ),
      ),
    database
      .select()
      .from(productVariants)
      .where(eq(productVariants.productId, source.id))
      .orderBy(asc(productVariants.sortOrder)),
  ]);
  const slug = await allocateUniqueProductSlug(
    database,
    requestedName ?? `${source.name}-copy`,
  );
  const [created] = await database.transaction(async (transaction) => {
    const [product] = await transaction
      .insert(products)
      .values({
        organizationId,
        name: requestedName ?? `${source.name} Copy`,
        slug,
        summary: source.summary,
        description: source.description,
        brandId: source.brandId,
        status: 'draft',
        coverMediaId: source.coverMediaId,
      })
      .returning();
    if (!product) throw new Error('Product copy was not created');
    if (mediaRows.length) {
      await transaction.insert(productMedia).values(
        mediaRows.map((row) => ({
          productId: product.id,
          mediaId: row.mediaId,
          sortOrder: row.sortOrder,
          role: row.role,
        })),
      );
    }
    if (taxonomyRows.length) {
      await transaction.insert(entityTaxonomies).values(
        taxonomyRows.map((row) => ({
          entityType: 'product' as const,
          entityId: product.id,
          taxonomyId: row.taxonomyId,
        })),
      );
    }
    if (variantRows.length) {
      await transaction.insert(productVariants).values(
        variantRows.map((row) => ({
          productId: product.id,
          name: row.name,
          sku: `${row.sku}-copy`,
          itemNumber: row.itemNumber,
          specification: row.specification,
          priceAmount: row.priceAmount,
          currency: row.currency,
          availability: row.availability,
          minOrderQuantity: row.minOrderQuantity,
          mixBatchRule: row.mixBatchRule,
          isDefault: row.isDefault,
          sortOrder: row.sortOrder,
        })),
      );
    }
    await transaction.insert(auditLogs).values({
      organizationId,
      adminUserId,
      action: 'product.copy',
      targetType: 'product',
      targetId: product.id,
      summary: {
        sourceProductId: source.id,
        mediaIds: mediaRows.map((row) => row.mediaId),
      },
    });
    return [product];
  });
  return {
    product: created,
    sourceProductId: source.id,
    sharedMediaIds: mediaRows.map((row) => row.mediaId),
    copiedMediaRelations: mediaRows.length,
  };
}

export interface StoreOperationOptions {
  database: Database;
  appOrigin?: string;
  taskQueue?: TaskQueue;
}

export function registerStoreOperationRoutes(
  app: FastifyInstance,
  options: StoreOperationOptions,
): void {
  const appOrigin = requireTrustedAppOrigin(options.appOrigin);

  app.post('/api/v1/admin/products/:id/copy', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, appOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      options.database,
      'product.write',
    );
    if (!admin) return;
    const parsed = copyInputSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      sendError(
        reply,
        400,
        'VALIDATION_ERROR',
        'api.storeOps.invalidProductCopy',
        request.id,
      );
      return;
    }
    const productId = parseUuidParam((request.params as { id?: string }).id);
    if (!productId) {
      sendError(reply, 404, 'NOT_FOUND', 'api.products.notFound', request.id);
      return;
    }
    try {
      reply.code(201).send({
        data: await copyProduct(
          options.database,
          admin.organizationId!,
          admin.id,
          productId,
          parsed.data.name,
        ),
      });
    } catch (copyError) {
      const code = copyError instanceof Error ? copyError.message : '';
      sendError(
        reply,
        code === 'NOT_FOUND' ? 404 : 409,
        code === 'NOT_FOUND' ? 'NOT_FOUND' : 'COPY_REJECTED',
        code === 'NOT_FOUND'
          ? 'api.products.notFound'
          : 'api.storeOps.productCopyFailed',
        request.id,
      );
    }
  });

  app.post('/api/v1/admin/price-changes/preview', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, appOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      options.database,
      'product.write',
    );
    if (!admin) return;
    const parsed = pricePreviewSchema.safeParse(request.body);
    if (!parsed.success) {
      sendError(
        reply,
        400,
        'VALIDATION_ERROR',
        'api.storeOps.invalidPriceAdjustment',
        request.id,
      );
      return;
    }
    try {
      const batch = await createPricePreview(
        options.database,
        admin.organizationId!,
        [...new Set(parsed.data.productIds)],
        parsed.data.mode,
        parsed.data.value,
        parsed.data.idempotencyKey ?? `price-preview:${randomUUID()}`,
      );
      reply.code(201).send({ data: batch });
    } catch (previewError) {
      const message =
        previewError instanceof Error ? previewError.message : '';
      const isMissingProducts = message.includes('not found');
      sendError(
        reply,
        isMissingProducts ? 404 : 409,
        isMissingProducts ? 'NOT_FOUND' : 'CONFLICT',
        isMissingProducts
          ? 'api.products.batchNotFound'
          : 'api.storeOps.pricePreviewFailed',
        request.id,
      );
    }
  });

  app.post('/api/v1/admin/price-changes/:id/apply', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, appOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      options.database,
      'product.write',
    );
    if (!admin) return;
    const batchId = parseUuidParam((request.params as { id?: string }).id);
    if (!batchId) {
      sendError(
        reply,
        404,
        'NOT_FOUND',
        'api.storeOps.priceBatchNotFound',
        request.id,
      );
      return;
    }
    try {
      const result = await applyPriceBatch(
        options.database,
        admin.organizationId!,
        batchId,
      );
      if (result.changed) {
        await options.database.insert(auditLogs).values({
          organizationId: admin.organizationId,
          adminUserId: admin.id,
          action: 'price_change.apply',
          targetType: 'price_change_batch',
          targetId: result.batch.id,
          summary: { changes: result.batch.changes.length },
        });
      }
      reply.send({ data: result.batch });
    } catch (applyError) {
      const code = applyError instanceof Error ? applyError.message : '';
      const messageKey: ApiMessageKey =
        code === 'NOT_FOUND'
          ? 'api.storeOps.priceBatchNotFound'
          : code === 'PRICE_BATCH_CLOSED'
            ? 'api.storeOps.priceBatchClosed'
            : code === 'PRICE_CHANGED'
              ? 'api.storeOps.priceChanged'
              : 'api.storeOps.priceChangeFailed';
      sendError(
        reply,
        code === 'NOT_FOUND' ? 404 : 409,
        code === 'NOT_FOUND' ? 'NOT_FOUND' : 'CONFLICT',
        messageKey,
        request.id,
      );
    }
  });

  app.post(
    '/api/v1/admin/price-changes/:id/rollback',
    async (request, reply) => {
      if (!assertTrustedOrigin(request, reply, appOrigin)) return;
      const admin = await requirePermission(
        request,
        reply,
        options.database,
        'product.write',
      );
      if (!admin) return;
      const batchId = parseUuidParam((request.params as { id?: string }).id);
      if (!batchId) {
        sendError(
          reply,
          404,
          'NOT_FOUND',
          'api.storeOps.priceBatchNotFound',
          request.id,
        );
        return;
      }
      try {
        const result = await rollbackPriceBatch(
          options.database,
          admin.organizationId!,
          batchId,
        );
        if (result.changed) {
          await options.database.insert(auditLogs).values({
            organizationId: admin.organizationId,
            adminUserId: admin.id,
            action: 'price_change.rollback',
            targetType: 'price_change_batch',
            targetId: result.batch.id,
            summary: { changes: result.batch.changes.length },
          });
        }
        reply.send({ data: result.batch });
      } catch (rollbackError) {
        const code =
          rollbackError instanceof Error ? rollbackError.message : '';
        const messageKey: ApiMessageKey =
          code === 'NOT_FOUND'
            ? 'api.storeOps.priceBatchNotFound'
            : code === 'PRICE_BATCH_NOT_APPLIED'
              ? 'api.storeOps.priceBatchNotApplied'
              : code === 'PRICE_CHANGED'
                ? 'api.storeOps.priceChanged'
                : 'api.storeOps.priceRollbackFailed';
        sendError(
          reply,
          code === 'NOT_FOUND' ? 404 : 409,
          code === 'NOT_FOUND' ? 'NOT_FOUND' : 'CONFLICT',
          messageKey,
          request.id,
        );
      }
    },
  );

  app.get('/api/v1/admin/price-changes/:id', async (request, reply) => {
    const admin = await requirePermission(
      request,
      reply,
      options.database,
      'product.read',
    );
    if (!admin) return;
    const batchId = parseUuidParam((request.params as { id?: string }).id);
    if (!batchId) {
      sendError(
        reply,
        404,
        'NOT_FOUND',
        'api.storeOps.priceChangeBatchNotFound',
        request.id,
      );
      return;
    }
    const [batch] = await options.database
      .select()
      .from(batchJobs)
      .where(
        and(
          eq(batchJobs.id, batchId),
          eq(batchJobs.organizationId, admin.organizationId!),
          eq(batchJobs.jobType, 'price_change'),
        ),
      )
      .limit(1);
    if (!batch) {
      sendError(
        reply,
        404,
        'NOT_FOUND',
        'api.storeOps.priceChangeBatchNotFound',
        request.id,
      );
      return;
    }
    reply.send({ data: serializePriceBatch(batch) });
  });

  app.post('/api/v1/admin/media/auto-link', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, appOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      options.database,
      'media.write',
    );
    if (!admin) return;
    const parsed = autoLinkSchema.safeParse(request.body);
    if (!parsed.success) {
      sendError(
        reply,
        400,
        'VALIDATION_ERROR',
        'api.storeOps.invalidMediaAutoLink',
        request.id,
      );
      return;
    }
    const mediaIds = [...new Set(parsed.data.mediaIds)];
    const mediaRows = await options.database
      .select({ id: media.id, originalName: media.originalName })
      .from(media)
      .where(
        and(
          eq(media.organizationId, admin.organizationId!),
          inArray(media.id, mediaIds),
          isNull(media.deletedAt),
        ),
      );
    if (mediaRows.length !== mediaIds.length) {
      sendError(
        reply,
        404,
        'NOT_FOUND',
        'api.mediaTaxonomy.mediaNotFound',
        request.id,
      );
      return;
    }
    const productRows = await options.database
      .select({
        id: products.id,
        sku: productVariants.sku,
        itemNumber: productVariants.itemNumber,
      })
      .from(products)
      .leftJoin(
        productVariants,
        and(
          eq(productVariants.productId, products.id),
          eq(productVariants.isDefault, true),
        ),
      )
      .where(
        and(
          eq(products.organizationId, admin.organizationId!),
          isNull(products.deletedAt),
        ),
      );
    const links: Array<{ mediaId: string; productIds: string[] }> = [];
    const unmatched: string[] = [];
    for (const mediaRow of mediaRows) {
      const parts = filenameParts(mediaRow.originalName);
      const matching = productRows.filter((product) =>
        matchesProduct(parts, product.sku, product.itemNumber),
      );
      if (matching.length !== 1) {
        unmatched.push(mediaRow.id);
        continue;
      }
      for (const product of matching) {
        const [maxRow] = await options.database
          .select({
            maxSort: sql<number>`coalesce(max(${productMedia.sortOrder}), -1)`,
          })
          .from(productMedia)
          .where(eq(productMedia.productId, product.id));
        await options.database
          .insert(productMedia)
          .values({
            productId: product.id,
            mediaId: mediaRow.id,
            sortOrder: Number(maxRow?.maxSort ?? -1) + 1,
            role: 'gallery',
          })
          .onConflictDoNothing();
      }
      links.push({
        mediaId: mediaRow.id,
        productIds: matching.map((product) => product.id),
      });
    }
    await options.database.insert(auditLogs).values({
      organizationId: admin.organizationId,
      adminUserId: admin.id,
      action: 'media.auto_link',
      targetType: 'media',
      summary: { mediaIds, links, unmatched },
    });
    reply.send({ data: { links, unmatched } });
  });

  app.post('/api/v1/admin/catalog-sync-jobs', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, appOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      options.database,
      'product.write',
    );
    if (!admin) return;
    if (!options.taskQueue) {
      sendError(
        reply,
        503,
        'TASK_QUEUE_UNAVAILABLE',
        'api.storeOps.catalogSyncNotConfigured',
        request.id,
      );
      return;
    }
    const parsed = syncSchema.safeParse(request.body);
    if (!parsed.success) {
      sendError(
        reply,
        400,
        'VALIDATION_ERROR',
        'api.storeOps.invalidCatalogSync',
        request.id,
      );
      return;
    }
    const productIds = [...new Set(parsed.data.productIds)];
    const albumIds = [...new Set(parsed.data.albumIds)];
    const [productCount, albumCount] = await Promise.all([
      options.database
        .select({ id: products.id })
        .from(products)
        .where(
          and(
            eq(products.organizationId, admin.organizationId!),
            inArray(products.id, productIds),
            isNull(products.deletedAt),
          ),
        ),
      options.database
        .select({ id: albums.id })
        .from(albums)
        .where(
          and(
            eq(albums.organizationId, admin.organizationId!),
            inArray(albums.id, albumIds),
            isNull(albums.deletedAt),
          ),
        ),
    ]);
    if (
      productCount.length !== productIds.length ||
      albumCount.length !== albumIds.length
    ) {
      sendError(
        reply,
        404,
        'NOT_FOUND',
        'api.storeOps.catalogSyncTargetsNotFound',
        request.id,
      );
      return;
    }
    const totalCount = productIds.length * albumIds.length;
    const [created] = await options.database
      .insert(batchJobs)
      .values({
        organizationId: admin.organizationId!,
        jobType: 'catalog_sync',
        status: 'queued',
        idempotencyKey: parsed.data.idempotencyKey,
        payload: {
          productIds,
          albumIds,
          totalCount,
        },
        result: {
          completedCount: 0,
        },
      })
      .onConflictDoNothing({
        target: [
          batchJobs.organizationId,
          batchJobs.jobType,
          batchJobs.idempotencyKey,
        ],
      })
      .returning();
    const job =
      created ??
      (
        await options.database
          .select()
          .from(batchJobs)
          .where(
            and(
              eq(batchJobs.organizationId, admin.organizationId!),
              eq(batchJobs.jobType, 'catalog_sync'),
              eq(batchJobs.idempotencyKey, parsed.data.idempotencyKey),
            ),
          )
          .limit(1)
      )[0];
    if (!job) {
      sendError(
        reply,
        409,
        'CONFLICT',
        'api.storeOps.catalogSyncIdempotencyNotFound',
        request.id,
      );
      return;
    }
    if (created && !job.taskId) {
      try {
        const task = await options.taskQueue.enqueue({
          organizationId: admin.organizationId!,
          kind: 'report',
          idempotencyKey: `catalog-sync:${admin.organizationId}:${parsed.data.idempotencyKey}`,
          payload: { task: 'catalog-sync', jobId: job.id },
        });
        const [updated] = await options.database
          .update(batchJobs)
          .set({ taskId: task.id, updatedAt: new Date() })
          .where(eq(batchJobs.id, job.id))
          .returning();
        await options.database.insert(auditLogs).values({
          organizationId: admin.organizationId,
          adminUserId: admin.id,
          action: 'catalog_sync.enqueue',
          targetType: 'catalog_sync_job',
          targetId: job.id,
          summary: { taskId: task.id, totalCount },
        });
        reply.code(202).send({ data: serializeCatalogSyncJob(updated ?? job) });
        return;
      } catch (enqueueError) {
        await options.database
          .update(batchJobs)
          .set({
            status: 'failed',
            error:
              enqueueError instanceof Error
                ? enqueueError.message
                : 'Task enqueue failed',
            updatedAt: new Date(),
          })
          .where(eq(batchJobs.id, job.id));
        sendError(
          reply,
          503,
          'TASK_QUEUE_UNAVAILABLE',
          'api.storeOps.catalogSyncQueueFailed',
          request.id,
        );
        return;
      }
    }
    reply.code(202).send({ data: serializeCatalogSyncJob(job) });
  });

  app.get('/api/v1/admin/catalog-sync-jobs/:id', async (request, reply) => {
    const admin = await requirePermission(
      request,
      reply,
      options.database,
      'product.read',
    );
    if (!admin) return;
    const jobId = parseUuidParam((request.params as { id?: string }).id);
    if (!jobId) {
      sendError(
        reply,
        404,
        'NOT_FOUND',
        'api.storeOps.catalogSyncJobNotFound',
        request.id,
      );
      return;
    }
    const [job] = await options.database
      .select()
      .from(batchJobs)
      .where(
        and(
          eq(batchJobs.id, jobId),
          eq(batchJobs.organizationId, admin.organizationId!),
          eq(batchJobs.jobType, 'catalog_sync'),
        ),
      )
      .limit(1);
    if (!job) {
      sendError(
        reply,
        404,
        'NOT_FOUND',
        'api.storeOps.catalogSyncJobNotFound',
        request.id,
      );
      return;
    }
    reply.send({ data: serializeCatalogSyncJob(job) });
  });
}

export async function runCatalogSyncTask(context: {
  database?: Database;
  task: TaskRecord;
  assertLease: () => Promise<void>;
}): Promise<void> {
  if (!context.database)
    throw new Error('Catalog sync database is unavailable');
  const jobId = context.task.payload.jobId;
  if (typeof jobId !== 'string')
    throw new Error('Catalog sync job id is missing');
  const database = context.database;
  const [job] = await database
    .select()
    .from(batchJobs)
    .where(and(eq(batchJobs.id, jobId), eq(batchJobs.jobType, 'catalog_sync')))
    .limit(1);
  if (!job) throw new Error('Catalog sync job not found');
  const syncJob = serializeCatalogSyncJob(job);
  const pairs = syncJob.productIds.flatMap((productId) =>
    syncJob.albumIds.map((albumId) => ({ productId, albumId })),
  );
  try {
    await database
      .update(batchJobs)
      .set({ status: 'running', error: null, updatedAt: new Date() })
      .where(eq(batchJobs.id, job.id));
    for (
      let index = Math.min(syncJob.completedCount, pairs.length);
      index < pairs.length;
      index += 1
    ) {
      const pair = pairs[index]!;
      await database.transaction(async (transaction) => {
        const [existing] = await transaction
          .select({ id: albumItems.id })
          .from(albumItems)
          .where(
            and(
              eq(albumItems.albumId, pair.albumId),
              eq(albumItems.productId, pair.productId),
            ),
          )
          .limit(1);
        if (!existing) {
          const [maxRow] = await transaction
            .select({
              maxSort: sql<number>`coalesce(max(${albumItems.sortOrder}), -1)`,
            })
            .from(albumItems)
            .where(eq(albumItems.albumId, pair.albumId));
          await transaction.insert(albumItems).values({
            albumId: pair.albumId,
            itemType: 'product',
            productId: pair.productId,
            mediaId: null,
            caption: null,
            sortOrder: Number(maxRow?.maxSort ?? -1) + 1,
          });
        }
        await transaction
          .update(batchJobs)
          .set({ result: { completedCount: index + 1 }, updatedAt: new Date() })
          .where(eq(batchJobs.id, job.id));
      });
      await context.assertLease();
    }
    await database
      .update(batchJobs)
      .set({
        status: 'completed',
        result: { completedCount: pairs.length },
        updatedAt: new Date(),
      })
      .where(eq(batchJobs.id, job.id));
    if (syncJob.productIds.length) {
      try {
        await evaluateAndEnqueuePublicArrivals(database, {
          organizationId: job.organizationId,
          candidateProductIds: syncJob.productIds,
          triggerSource: 'catalog_sync',
        });
      } catch (arrivalError) {
        // 同步主任务已落库完成，上新通知入队异常不覆盖同步任务终态
        console.error(
          'Failed to enqueue new arrivals after catalog sync:',
          arrivalError,
        );
      }
    }
    await database.insert(auditLogs).values({
      organizationId: job.organizationId,
      action: 'catalog_sync.complete',
      targetType: 'catalog_sync_job',
      targetId: job.id,
      summary: { totalCount: pairs.length },
    });
  } catch (error) {
    await database
      .update(batchJobs)
      .set({
        status: 'failed',
        error:
          error instanceof Error
            ? error.message.slice(0, 500)
            : 'Catalog sync failed',
        updatedAt: new Date(),
      })
      .where(eq(batchJobs.id, job.id));
    throw error;
  }
}
