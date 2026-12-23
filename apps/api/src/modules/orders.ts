import { Readable } from 'node:stream';

import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import {
  type CreateOrderInput,
  createOrderSchema,
  orderStatusSchema,
} from '@album-commerce/contracts';

import {
  albumItems,
  albums,
  auditLogs,
  coupons,
  orderItems,
  orders,
  products,
  productVariants,
} from '../db/schema.js';
import type { Database } from '../infra/database.js';
import {
  extractLocalizedErrorMeta,
  sendLocalizedError,
  type ApiMessageKey,
} from '../i18n/index.js';
import {
  executeIdempotentMutation,
  parseIdempotencyKeyHeader,
} from '../infra/idempotency.js';
import { enforceRequestRate } from '../infra/request-rate-limit.js';
import type { TaskQueue } from '../infra/task-queue.js';
import { assertTrustedOrigin, requireStoreAdmin } from './auth.js';
import { albumNotExpired } from './album-lifecycle.js';
import { publicTarget, publicTargetOrganizationId } from './engagement.js';
import { enqueueFeishuAlert } from './feishu-webhook.js';
import { syncOrderRetentionChannels } from './order-archive.js';
import {
  enqueueOrderReceiptEmail,
  extractBuyerEmail,
} from './order-email.js';
import { getPrivateAlbumPricingContext } from './private-album-shares.js';
import { PricingQuoteError, quoteItems } from './pricing.js';
import { isFeatureEnabled } from './settings.js';
import { parseUuidParam } from './validation-helpers.js';

const orderFilterSchema = z
  .object({ status: orderStatusSchema.optional() })
  .strict();
const orderPatchSchema = z
  .object({ status: z.enum(['accepted', 'cancelled']) })
  .strict();
const createCouponSchema = z
  .object({
    code: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9_-]{3,32}$/),
    discountType: z.enum(['fixed', 'percentage']),
    discountValue: z.number().int().positive().refine(Number.isSafeInteger),
    currency: z.string().regex(/^[A-Z]{3}$/),
    minimumSubtotalAmount: z
      .number()
      .int()
      .nonnegative()
      .refine(Number.isSafeInteger)
      .nullable()
      .optional(),
    startsAt: z.iso.datetime({ offset: true }),
    expiresAt: z.iso.datetime({ offset: true }),
  })
  .strict()
  .refine(
    (value) =>
      Date.parse(value.expiresAt) > Date.parse(value.startsAt) &&
      (value.discountType === 'fixed' || value.discountValue < 10_000),
    { path: ['expiresAt'], message: 'Invalid coupon rules' },
  );
const couponPatchSchema = z.object({ isActive: z.boolean() }).strict();

export function calculateCouponDiscount(
  coupon: Pick<
    typeof coupons.$inferSelect,
    | 'isActive'
    | 'startsAt'
    | 'expiresAt'
    | 'currency'
    | 'minimumSubtotalAmount'
    | 'discountType'
    | 'discountValue'
  >,
  subtotalAmount: number,
  currency: string,
  now: Date,
): number | null {
  if (
    !coupon.isActive ||
    coupon.startsAt > now ||
    coupon.expiresAt <= now ||
    coupon.currency !== currency ||
    (coupon.minimumSubtotalAmount !== null &&
      subtotalAmount < coupon.minimumSubtotalAmount)
  )
    return null;

  const discountAmount =
    coupon.discountType === 'fixed'
      ? coupon.discountValue
      : Number(
          (BigInt(subtotalAmount) * BigInt(coupon.discountValue)) / 10_000n,
        );
  return Number.isSafeInteger(discountAmount) &&
    discountAmount > 0 &&
    discountAmount < subtotalAmount
    ? discountAmount
    : null;
}

type OrderItemInput = CreateOrderInput['items'][number];

async function prepareOrderSnapshot(
  database: Database,
  input: {
    organizationId: string;
    pricingGroupId: string | null;
    items: OrderItemInput[];
  },
) {
  const quoted = await quoteItems(database, {
    organizationId: input.organizationId,
    pricingGroupId: input.pricingGroupId,
    items: input.items,
    now: new Date(),
  });
  const productIds = [...new Set(input.items.map((item) => item.productId))];
  const productsById = await database
    .select()
    .from(products)
    .where(
      and(
        inArray(products.id, productIds),
        eq(products.organizationId, input.organizationId),
        eq(products.status, 'published'),
        isNull(products.deletedAt),
      ),
    );
  const variantIds = input.items
    .map((item) => item.variantId)
    .filter((id): id is string => Boolean(id));
  const variants = variantIds.length
    ? await database
        .select()
        .from(productVariants)
        .where(inArray(productVariants.id, variantIds))
    : [];
  const productMap = new Map(
    productsById.map((product) => [product.id, product]),
  );
  const variantMap = new Map(variants.map((variant) => [variant.id, variant]));
  if (productsById.length !== productIds.length)
    throw new PricingQuoteError('api.orders.productUnavailable');
  if (
    input.items.some((item) => {
      const product = productMap.get(item.productId);
      const variant = item.variantId
        ? variantMap.get(item.variantId)
        : variants.find((v) => v.productId === item.productId && v.isDefault) ??
          variants.find((v) => v.productId === item.productId);
      return (
        !product ||
        (item.variantId && (!variant || variant.productId !== product.id)) ||
        variant?.availability === 'out_of_stock' ||
        variant?.availability === 'contact_for_price'
      );
    })
  )
    throw new PricingQuoteError('api.orders.productUnavailable');

  const currencies = new Set(quoted.items.map((item) => item.currency));
  const subtotalAmount = quoted.items.reduce(
    (total, item) => total + item.lineTotalAmount,
    0,
  );
  if (
    currencies.size !== 1 ||
    !Number.isSafeInteger(subtotalAmount) ||
    subtotalAmount < 0
  )
    throw new PricingQuoteError('api.orders.invalidTotal');

  return {
    currency: [...currencies][0]!,
    subtotalAmount,
    itemSnapshots: quoted.items.map((item) => {
      const product = productMap.get(item.productId)!;
      const variant = item.variantId
        ? variantMap.get(item.variantId)
        : variants.find((v) => v.productId === item.productId && v.isDefault) ??
          variants.find((v) => v.productId === item.productId);
      return {
        productId: product.id,
        variantId: item.variantId ? (variant?.id ?? null) : null,
        productName: product.name,
        variantName: item.variantId ? (variant?.name ?? null) : null,
        itemSpecification: variant?.specification ?? null,
        quantity: item.quantity,
        unitPriceAmount: item.unitPriceAmount,
        lineTotalAmount: item.lineTotalAmount,
        currency: item.currency,
      };
    }),
  };
}

function sendError(
  reply: FastifyReply,
  status: number,
  code: string,
  messageKey: ApiMessageKey,
  requestId: string,
): void {
  sendLocalizedError(reply, { status, code, messageKey, requestId });
}

function requireOrderAdministrator(
  request: FastifyRequest,
  reply: FastifyReply,
  database: Database,
  permission: 'customer.read' | 'customer.write',
) {
  return requireStoreAdmin(
    request,
    reply,
    database,
    permission,
    'api.orders.adminRequired',
  );
}

function csvCell(value: string | number | null): string {
  const raw = value === null ? '' : String(value);
  const text = /^[=+@\-\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${text.replaceAll('"', '""')}"`;
}

export function registerOrderRoutes(
  app: FastifyInstance,
  database: Database,
  appOrigin: string,
  orderRateLimit = { max: 5, windowMs: 60_000 },
  deliveryOptions?: {
    taskQueue?: TaskQueue;
    orderArchiveDir?: string;
    emailReceiptConfigured?: boolean;
  },
): void {
  app.get('/api/v1/admin/coupons', async (request, reply) => {
    const admin = await requireOrderAdministrator(
      request,
      reply,
      database,
      'customer.read',
    );
    if (!admin) return;
    const rows = await database
      .select()
      .from(coupons)
      .where(eq(coupons.organizationId, admin.organizationId!))
      .orderBy(desc(coupons.createdAt));
    reply.send({ data: rows });
  });

  app.post('/api/v1/admin/coupons', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, appOrigin)) return;
    const admin = await requireOrderAdministrator(
      request,
      reply,
      database,
      'customer.write',
    );
    if (!admin) return;
    const parsed = createCouponSchema.safeParse(request.body);
    if (
      !parsed.success ||
      (parsed.success &&
        parsed.data.discountType === 'fixed' &&
        !Number.isSafeInteger(parsed.data.discountValue))
    ) {
      sendError(reply, 400, 'VALIDATION_ERROR', 'api.orders.invalidCoupon', request.id);
      return;
    }
    const input = parsed.data;
    await executeIdempotentMutation({
      database,
      request,
      reply,
      scope: `admin.coupon.create:${admin.organizationId}`,
      payload: input,
      run: async () => {
        const coupon = await database.transaction(async (transaction) => {
          const [created] = await transaction
            .insert(coupons)
            .values({
              organizationId: admin.organizationId!,
              code: input.code.toUpperCase(),
              discountType: input.discountType,
              discountValue: input.discountValue,
              currency: input.currency,
              minimumSubtotalAmount: input.minimumSubtotalAmount ?? null,
              startsAt: new Date(input.startsAt),
              expiresAt: new Date(input.expiresAt),
            })
            .onConflictDoNothing()
            .returning();
          if (!created) return null;
          await transaction.insert(auditLogs).values({
            organizationId: admin.organizationId,
            adminUserId: admin.id,
            action: 'coupon.create',
            targetType: 'coupon',
            targetId: created.id,
            summary: { code: created.code, discountType: created.discountType },
          });
          return created;
        });
        if (!coupon) {
          sendError(
            reply,
            409,
            'CONFLICT',
            'api.orders.couponExists',
            request.id,
          );
          return null;
        }
        return { statusCode: 201, body: { data: coupon } };
      },
    });
  });

  app.patch('/api/v1/admin/coupons/:id', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, appOrigin)) return;
    const admin = await requireOrderAdministrator(
      request,
      reply,
      database,
      'customer.write',
    );
    if (!admin) return;
    const id = (request.params as { id?: string }).id ?? '';
    const parsed = couponPatchSchema.safeParse(request.body);
    if (!z.uuid().safeParse(id).success || !parsed.success) {
      sendError(reply, 400, 'VALIDATION_ERROR', 'api.orders.invalidCoupon', request.id);
      return;
    }
    const coupon = await database.transaction(async (transaction) => {
      const [updated] = await transaction
        .update(coupons)
        .set({ isActive: parsed.data.isActive, updatedAt: new Date() })
        .where(
          and(
            eq(coupons.id, id),
            eq(coupons.organizationId, admin.organizationId!),
          ),
        )
        .returning();
      if (!updated) return null;
      await transaction.insert(auditLogs).values({
        organizationId: admin.organizationId,
        adminUserId: admin.id,
        action: 'coupon.update',
        targetType: 'coupon',
        targetId: updated.id,
        summary: { isActive: updated.isActive },
      });
      return updated;
    });
    if (!coupon) {
      sendError(reply, 404, 'NOT_FOUND', 'api.orders.couponNotFound', request.id);
      return;
    }
    reply.send({ data: coupon });
  });

  app.delete('/api/v1/admin/coupons/:id', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, appOrigin)) return;
    const admin = await requireOrderAdministrator(
      request,
      reply,
      database,
      'customer.write',
    );
    if (!admin) return;
    const id = parseUuidParam((request.params as { id?: string }).id);
    if (!id) {
      sendError(reply, 404, 'NOT_FOUND', 'api.orders.couponNotFound', request.id);
      return;
    }
    const deleted = await database.transaction(async (transaction) => {
      const [row] = await transaction
        .delete(coupons)
        .where(
          and(
            eq(coupons.id, id),
            eq(coupons.organizationId, admin.organizationId!),
          ),
        )
        .returning({ id: coupons.id, code: coupons.code });
      if (!row) return null;
      await transaction.insert(auditLogs).values({
        organizationId: admin.organizationId,
        adminUserId: admin.id,
        action: 'coupon.delete',
        targetType: 'coupon',
        targetId: row.id,
        summary: { code: row.code },
      });
      return row;
    });
    if (!deleted) {
      sendError(reply, 404, 'NOT_FOUND', 'api.orders.couponNotFound', request.id);
      return;
    }
    reply.send({ data: { ok: true } });
  });

  app.post('/api/v1/public/orders', async (request, reply) => {
    if (
      !enforceRequestRate(
        request,
        reply,
        'order',
        orderRateLimit.max,
        orderRateLimit.windowMs,
      )
    )
      return;
    if (!assertTrustedOrigin(request, reply, appOrigin)) return;
    const rawOrderBody =
      request.body && typeof request.body === 'object'
        ? (request.body as Record<string, unknown>)
        : {};
    const headerIdem = parseIdempotencyKeyHeader(request);
    const normalizedBody =
      rawOrderBody.idempotencyKey === undefined && headerIdem.status === 'valid'
        ? { ...rawOrderBody, idempotencyKey: headerIdem.key }
        : request.body;
    const parsed = createOrderSchema.safeParse(normalizedBody);
    if (!parsed.success) {
      sendError(reply, 400, 'VALIDATION_ERROR', 'api.orders.invalidOrder', request.id);
      return;
    }

    let organizationId: string | null = null;
    let albumId: string | null = null;
    let pricingGroupId: string | null = null;
    if (parsed.data.albumSlug) {
      const [album] = await database
        .select({
          id: albums.id,
          organizationId: albums.organizationId,
          visibility: albums.visibility,
        })
        .from(albums)
        .where(
          and(
            eq(albums.slug, parsed.data.albumSlug),
            eq(albums.status, 'published'),
            albumNotExpired(),
            isNull(albums.deletedAt),
          ),
        )
        .limit(1);
      if (!album) {
        sendError(reply, 404, 'NOT_FOUND', 'api.albums.notFound', request.id);
        return;
      }
      if (album.visibility === 'private') {
        const context = await getPrivateAlbumPricingContext(
          database,
          request,
          album.id,
        );
        if (!context) {
          sendError(reply, 404, 'NOT_FOUND', 'api.albums.notFound', request.id);
          return;
        }
        pricingGroupId = context.pricingGroupId;
      } else if (album.visibility !== 'public') {
        sendError(reply, 404, 'NOT_FOUND', 'api.albums.notFound', request.id);
        return;
      }
      organizationId = album.organizationId;
      albumId = album.id;
      const listed = await database
        .select({ productId: albumItems.productId })
        .from(albumItems)
        .where(
          and(
            eq(albumItems.albumId, album.id),
            eq(albumItems.itemType, 'product'),
            inArray(
              albumItems.productId,
              parsed.data.items.map((item) => item.productId),
            ),
          ),
        );
      if (
        new Set(listed.map((item) => item.productId)).size !==
        new Set(parsed.data.items.map((item) => item.productId)).size
      ) {
        sendError(reply, 404, 'NOT_FOUND', 'api.products.notFound', request.id);
        return;
      }
    } else {
      const organizationIds = await Promise.all(
        parsed.data.items.map(async (item) => {
          if (!(await publicTarget(database, 'product', item.productId)))
            return null;
          return publicTargetOrganizationId(
            database,
            'product',
            item.productId,
          );
        }),
      );
      const uniqueOrganizations = new Set(
        organizationIds.filter((id): id is string => id !== null),
      );
      if (
        organizationIds.some((id) => id === null) ||
        uniqueOrganizations.size !== 1
      ) {
        sendError(reply, 404, 'NOT_FOUND', 'api.products.notFound', request.id);
        return;
      }
      organizationId = [...uniqueOrganizations][0] ?? null;
    }
    if (!organizationId) {
      sendError(reply, 404, 'NOT_FOUND', 'api.products.notFound', request.id);
      return;
    }

    const [existing] = await database
      .select({
        id: orders.id,
        status: orders.status,
        currency: orders.currency,
        subtotalAmount: orders.subtotalAmount,
        discountAmount: orders.discountAmount,
        couponCode: orders.couponCode,
        totalAmount: orders.totalAmount,
        createdAt: orders.createdAt,
      })
      .from(orders)
      .where(
        and(
          eq(orders.organizationId, organizationId),
          eq(orders.idempotencyKey, parsed.data.idempotencyKey),
        ),
      )
      .limit(1);
    if (existing) {
      reply.send({ data: existing });
      return;
    }

    try {
      const result = await database.transaction(async (transaction) => {
        const { currency, subtotalAmount, itemSnapshots } =
          await prepareOrderSnapshot(transaction as unknown as Database, {
            organizationId,
            pricingGroupId,
            items: parsed.data.items,
          });
        let couponCode: string | null = null;
        let discountAmount = 0;
        if (parsed.data.couponCode) {
          const [coupon] = await transaction
            .select()
            .from(coupons)
            .where(
              and(
                eq(coupons.organizationId, organizationId),
                eq(coupons.code, parsed.data.couponCode.toUpperCase()),
              ),
            )
            .for('update')
            .limit(1);
          const [duplicate] = await transaction
            .select({
              id: orders.id,
              status: orders.status,
              currency: orders.currency,
              subtotalAmount: orders.subtotalAmount,
              discountAmount: orders.discountAmount,
              couponCode: orders.couponCode,
              totalAmount: orders.totalAmount,
              createdAt: orders.createdAt,
            })
            .from(orders)
            .where(
              and(
                eq(orders.organizationId, organizationId),
                eq(orders.idempotencyKey, parsed.data.idempotencyKey),
              ),
            )
            .limit(1);
          if (duplicate) return { kind: 'order' as const, order: duplicate };
          const now = new Date();
          if (!coupon) return { kind: 'invalid_coupon' as const };
          const discount = calculateCouponDiscount(
            coupon,
            subtotalAmount,
            currency,
            now,
          );
          if (discount === null) return { kind: 'invalid_coupon' as const };
          discountAmount = discount;
          couponCode = coupon.code;
        }
        const totalAmount = subtotalAmount - discountAmount;
        const [created] = await transaction
          .insert(orders)
          .values({
            organizationId,
            albumId,
            idempotencyKey: parsed.data.idempotencyKey,
            name: parsed.data.name || null,
            contact: parsed.data.contact,
            consentAt: new Date(),
            currency,
            subtotalAmount,
            discountAmount,
            couponCode,
            totalAmount,
          })
          .onConflictDoNothing({
            target: [orders.organizationId, orders.idempotencyKey],
          })
          .returning({
            id: orders.id,
            status: orders.status,
            currency: orders.currency,
            subtotalAmount: orders.subtotalAmount,
            discountAmount: orders.discountAmount,
            couponCode: orders.couponCode,
            totalAmount: orders.totalAmount,
            createdAt: orders.createdAt,
          });
        if (!created) {
          const [duplicate] = await transaction
            .select({
              id: orders.id,
              status: orders.status,
              currency: orders.currency,
              subtotalAmount: orders.subtotalAmount,
              discountAmount: orders.discountAmount,
              couponCode: orders.couponCode,
              totalAmount: orders.totalAmount,
              createdAt: orders.createdAt,
            })
            .from(orders)
            .where(
              and(
                eq(orders.organizationId, organizationId),
                eq(orders.idempotencyKey, parsed.data.idempotencyKey),
              ),
            )
            .limit(1);
          return duplicate
            ? {
                kind: 'order' as const,
                order: duplicate,
                isNew: false,
                itemCount: itemSnapshots.length,
              }
            : { kind: 'conflict' as const };
        }
        await transaction
          .insert(orderItems)
          .values(
            itemSnapshots.map((item) => ({ ...item, orderId: created.id })),
          );
        await transaction.insert(auditLogs).values({
          organizationId,
          action: 'order.submit',
          targetType: 'order',
          targetId: created.id,
          summary: {
            itemCount: itemSnapshots.length,
            currency,
            subtotalAmount,
            discountAmount,
            totalAmount,
          },
        });
        return {
          kind: 'order' as const,
          order: created,
          isNew: true,
          itemCount: itemSnapshots.length,
        };
      });
      if (result.kind === 'invalid_coupon') {
        sendError(
          reply,
          422,
          'VALIDATION_ERROR',
          'api.orders.couponUnavailable',
          request.id,
        );
        return;
      }
      if (result.kind === 'conflict') {
        sendError(
          reply,
          409,
          'CONFLICT',
          'api.orders.submissionConflicted',
          request.id,
        );
        return;
      }
      if (result.isNew) {
        await syncOrderRetentionChannels({
          database,
          taskQueue: deliveryOptions?.taskQueue,
          organizationId,
          orderId: result.order.id,
          versionTag: 'created',
          orderArchiveDir: deliveryOptions?.orderArchiveDir,
          logger: request.log,
        });
        await enqueueFeishuAlert(deliveryOptions?.taskQueue, organizationId, {
          eventType: 'order.created',
          entityId: result.order.id,
          text: `[New Order] #${result.order.id.slice(0, 8)} · ${result.order.currency} · ${result.itemCount} item(s)`,
        }).catch(() => undefined);
        if (
          deliveryOptions?.emailReceiptConfigured &&
          extractBuyerEmail(parsed.data.contact) &&
          (await isFeatureEnabled(database, organizationId, 'emailReceipt'))
        ) {
          await enqueueOrderReceiptEmail(
            deliveryOptions.taskQueue,
            organizationId,
            result.order.id,
          ).catch(() => undefined);
        }
      }
      reply.code(201).send({ data: result.order });
    } catch (error) {
      if (error instanceof PricingQuoteError) {
        const meta = extractLocalizedErrorMeta(error);
        sendLocalizedError(reply, {
          status: 422,
          code: 'VALIDATION_ERROR',
          messageKey: meta.messageKey ?? 'api.orders.productUnavailable',
          params: meta.messageParams,
          requestId: request.id,
        });
        return;
      }
      throw error;
    }
  });

  app.get('/api/v1/admin/orders', async (request, reply) => {
    const admin = await requireOrderAdministrator(
      request,
      reply,
      database,
      'customer.read',
    );
    if (!admin) return;
    const parsed = orderFilterSchema.safeParse(request.query);
    if (!parsed.success) {
      sendError(
        reply,
        400,
        'VALIDATION_ERROR',
        'api.orders.invalidFilter',
        request.id,
      );
      return;
    }
    const rows = await database
      .select({
        id: orders.id,
        status: orders.status,
        subtotalAmount: orders.subtotalAmount,
        discountAmount: orders.discountAmount,
        couponCode: orders.couponCode,
        paymentStatus: orders.paymentStatus,
        paymentMethod: orders.paymentMethod,
        name: orders.name,
        contact: orders.contact,
        currency: orders.currency,
        totalAmount: orders.totalAmount,
        createdAt: orders.createdAt,
      })
      .from(orders)
      .where(
        and(
          eq(orders.organizationId, admin.organizationId!),
          parsed.data.status
            ? eq(orders.status, parsed.data.status)
            : undefined,
        ),
      )
      .orderBy(desc(orders.createdAt), desc(orders.id))
      .limit(500);
    reply.send({ data: rows });
  });

  app.get('/api/v1/admin/orders/export.csv', async (request, reply) => {
    const admin = await requireOrderAdministrator(
      request,
      reply,
      database,
      'customer.read',
    );
    if (!admin) return;
    if (
      !enforceRequestRate(
        request,
        reply,
        'admin-orders-export',
        10,
        60_000,
        admin.id,
        { keyBy: 'subject' },
      )
    )
      return;
    const organizationId = admin.organizationId!;

    // 使用分批流式导出（每批 500 条，单次上限 10,000 行），避免全表订单明细一次性驻留内存导致 OOM
    async function* generateOrderCsvChunks(): AsyncGenerator<string> {
      yield 'order_id,status,contact,name,currency,product,variant,specification,quantity,unit_amount,line_amount,created_at';
      const batchSize = 500;
      const maxRows = 10_000;
      let offset = 0;
      while (offset < maxRows) {
        const rows = await database
          .select({
            orderId: orders.id,
            status: orders.status,
            contact: orders.contact,
            name: orders.name,
            currency: orderItems.currency,
            productName: orderItems.productName,
            variantName: orderItems.variantName,
            itemSpecification: orderItems.itemSpecification,
            quantity: orderItems.quantity,
            unitPriceAmount: orderItems.unitPriceAmount,
            lineTotalAmount: orderItems.lineTotalAmount,
            createdAt: orders.createdAt,
          })
          .from(orders)
          .innerJoin(orderItems, eq(orderItems.orderId, orders.id))
          .where(eq(orders.organizationId, organizationId))
          .orderBy(desc(orders.createdAt), desc(orders.id), desc(orderItems.id))
          .limit(batchSize)
          .offset(offset);
        if (!rows.length) break;
        const lines = rows.map((row) =>
          [
            row.orderId,
            row.status,
            row.contact,
            row.name,
            row.currency,
            row.productName,
            row.variantName,
            row.itemSpecification,
            row.quantity,
            row.unitPriceAmount,
            row.lineTotalAmount,
            row.createdAt.toISOString(),
          ]
            .map(csvCell)
            .join(','),
        );
        yield `\r\n${lines.join('\r\n')}`;
        if (rows.length < batchSize) break;
        offset += batchSize;
      }
    }

    reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', 'attachment; filename="orders.csv"')
      .send(Readable.from(generateOrderCsvChunks()));
  });

  app.get('/api/v1/admin/orders/:id', async (request, reply) => {
    const admin = await requireOrderAdministrator(
      request,
      reply,
      database,
      'customer.read',
    );
    if (!admin) return;
    const id = parseUuidParam((request.params as { id?: string }).id);
    if (!id) {
      sendError(reply, 404, 'NOT_FOUND', 'api.orders.notFound', request.id);
      return;
    }
    const [order] = await database
      .select()
      .from(orders)
      .where(
        and(
          eq(orders.id, id),
          eq(orders.organizationId, admin.organizationId!),
        ),
      )
      .limit(1);
    if (!order) {
      sendError(reply, 404, 'NOT_FOUND', 'api.orders.notFound', request.id);
      return;
    }
    const items = await database
      .select()
      .from(orderItems)
      .where(eq(orderItems.orderId, order.id));
    reply.send({ data: { ...order, items } });
  });

  app.patch('/api/v1/admin/orders/:id', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, appOrigin)) return;
    const admin = await requireOrderAdministrator(
      request,
      reply,
      database,
      'customer.write',
    );
    if (!admin) return;
    const id = parseUuidParam((request.params as { id?: string }).id);
    if (!id) {
      sendError(reply, 404, 'NOT_FOUND', 'api.orders.notFound', request.id);
      return;
    }
    const parsed = orderPatchSchema.safeParse(request.body);
    if (!parsed.success) {
      sendError(
        reply,
        400,
        'VALIDATION_ERROR',
        'api.orders.invalidUpdate',
        request.id,
      );
      return;
    }
    const updated = await database.transaction(async (transaction) => {
      const [current] = await transaction
        .select({
          id: orders.id,
          status: orders.status,
          paymentStatus: orders.paymentStatus,
        })
        .from(orders)
        .where(
          and(
            eq(orders.id, id),
            eq(orders.organizationId, admin.organizationId!),
          ),
        )
        .for('update')
        .limit(1);
      if (!current) return { kind: 'missing' as const };
      if (current.status !== 'submitted') return { kind: 'terminal' as const };
      if (
        parsed.data.status === 'cancelled' &&
        current.paymentStatus !== 'unpaid' &&
        current.paymentStatus !== 'failed'
      )
        return { kind: 'payment_pending' as const };
      const [row] = await transaction
        .update(orders)
        .set({ status: parsed.data.status, updatedAt: new Date() })
        .where(eq(orders.id, current.id))
        .returning({ id: orders.id, status: orders.status });
      await transaction.insert(auditLogs).values({
        organizationId: admin.organizationId,
        adminUserId: admin.id,
        action: 'order.status',
        targetType: 'order',
        targetId: current.id,
        summary: { from: current.status, to: parsed.data.status },
      });
      return { kind: 'updated' as const, row };
    });
    if (updated.kind === 'missing') {
      sendError(reply, 404, 'NOT_FOUND', 'api.orders.notFound', request.id);
      return;
    }
    if (updated.kind === 'terminal') {
      sendError(
        reply,
        409,
        'CONFLICT',
        'api.orders.alreadyTerminal',
        request.id,
      );
      return;
    }
    if (updated.kind === 'payment_pending') {
      sendError(
        reply,
        409,
        'CONFLICT',
        'api.orders.resolvePendingPaymentBeforeCancel',
        request.id,
      );
      return;
    }
    if (updated.row) {
      await syncOrderRetentionChannels({
        database,
        taskQueue: deliveryOptions?.taskQueue,
        organizationId: admin.organizationId!,
        orderId: updated.row.id,
        versionTag: `status-${updated.row.status}`,
        orderArchiveDir: deliveryOptions?.orderArchiveDir,
        logger: request.log,
      });
    }
    reply.send({ data: updated.row });
  });

  app.get(
    '/api/v1/public/orders/:id/payment-status',
    async (request, reply) => {
      const id = (request.params as { id?: string }).id ?? '';
      if (!z.uuid().safeParse(id).success) {
        sendError(reply, 404, 'NOT_FOUND', 'api.orders.notFound', request.id);
        return;
      }
      const [order] = await database
        .select({
          paymentStatus: orders.paymentStatus,
          status: orders.status,
          subtotalAmount: orders.subtotalAmount,
          discountAmount: orders.discountAmount,
          couponCode: orders.couponCode,
          totalAmount: orders.totalAmount,
          currency: orders.currency,
        })
        .from(orders)
        .where(eq(orders.id, id))
        .limit(1);
      if (!order) {
        sendError(reply, 404, 'NOT_FOUND', 'api.orders.notFound', request.id);
        return;
      }
      reply.send({
        data: {
          paymentStatus: order.paymentStatus,
          status: order.status,
          subtotalAmount: order.subtotalAmount,
          discountAmount: order.discountAmount,
          couponCode: order.couponCode,
          totalAmount: order.totalAmount,
          currency: order.currency,
        },
      });
    },
  );
}
