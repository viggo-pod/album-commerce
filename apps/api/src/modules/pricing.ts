import { and, eq, gt, inArray, isNull, lte, lt, or } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import {
  albumItems,
  albums,
  auditLogs,
  productPriceRules,
  productVariants,
  products,
  taxonomies,
} from '../db/schema.js';
import type { Database } from '../infra/database.js';
import {
  LocalizedAppError,
  extractLocalizedErrorMeta,
  sendLocalizedError,
  type ApiMessageKey,
} from '../i18n/index.js';
import { enforceRequestRate } from '../infra/request-rate-limit.js';
import { assertTrustedOrigin, requirePermission } from './auth.js';
import { getPrivateAlbumPricingContext } from './private-album-shares.js';
import { albumNotExpired } from './album-lifecycle.js';
import { parseUuidParam } from './validation-helpers.js';

export interface PriceRule {
  id: string;
  pricingGroupId: string;
  productId: string;
  variantId: string | null;
  minQuantity: number;
  priceAmount: number;
  currency: string;
  validFrom: Date;
  validUntil: Date | null;
}

export class PricingQuoteError extends LocalizedAppError {
  constructor(messageKey: ApiMessageKey) {
    super(messageKey);
    this.name = 'PricingQuoteError';
  }
}

export interface QuoteItemInput {
  productId: string;
  variantId?: string | null;
  quantity: number;
}

export function resolveUnitPrice(input: {
  pricingGroupId: string | null;
  productId: string;
  variantId: string | null;
  quantity: number;
  productQuantity?: number;
  now: Date;
  basePriceAmount: number | null;
  baseCurrency: string;
  rules: PriceRule[];
}): {
  priceAmount: number;
  currency: string;
  minQuantity: number;
  ruleId: string | null;
} | null {
  const matches = input.rules.filter(
    (rule) =>
      input.pricingGroupId !== null &&
      rule.pricingGroupId === input.pricingGroupId &&
      rule.productId === input.productId &&
      (rule.variantId === null || rule.variantId === input.variantId) &&
      rule.minQuantity <=
        (rule.variantId
          ? input.quantity
          : (input.productQuantity ?? input.quantity)) &&
      rule.validFrom <= input.now &&
      (rule.validUntil === null || rule.validUntil > input.now),
  );
  matches.sort((left, right) => {
    const specificity =
      Number(right.variantId !== null) - Number(left.variantId !== null);
    return specificity || right.minQuantity - left.minQuantity;
  });
  const selected = matches[0];
  if (selected) {
    return {
      priceAmount: selected.priceAmount,
      currency: selected.currency,
      minQuantity: selected.minQuantity,
      ruleId: selected.id,
    };
  }
  if (input.basePriceAmount === null) return null;
  return {
    priceAmount: input.basePriceAmount,
    currency: input.baseCurrency,
    minQuantity: 1,
    ruleId: null,
  };
}

export function validateMixBatchQuantities(
  items: Array<{
    productId: string;
    variantId: string | null;
    quantity: number;
    minOrderQuantity: number;
    mixBatchRule: string | null;
  }>,
): void {
  const groups = new Map<string, { quantity: number; minimum: number }>();
  for (const item of items) {
    const mixKey = quantityGroupKey(item);
    const current = groups.get(mixKey) ?? { quantity: 0, minimum: 0 };
    current.quantity += item.quantity;
    current.minimum = Math.max(current.minimum, item.minOrderQuantity);
    groups.set(mixKey, current);
  }
  for (const group of groups.values()) {
    if (group.quantity < group.minimum) {
      throw new PricingQuoteError('api.pricing.minOrderNotMet');
    }
  }
}

function quantityGroupKey(item: {
  productId: string;
  variantId?: string | null;
  mixBatchRule: string | null;
}): string {
  return item.variantId && item.mixBatchRule
    ? JSON.stringify([item.productId, 'mix', item.mixBatchRule])
    : JSON.stringify([item.productId, 'item', item.variantId ?? null]);
}

const groupSchema = z
  .object({ name: z.string().trim().min(1).max(100) })
  .strict();
const ruleSchema = z
  .object({
    productId: z.uuid(),
    variantId: z.uuid().nullable().optional(),
    minQuantity: z.number().int().positive().max(1_000_000),
    priceAmount: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    currency: z.string().regex(/^[A-Z]{3}$/),
    validFrom: z.string().datetime({ offset: true }),
    validUntil: z.string().datetime({ offset: true }).nullable().optional(),
  })
  .strict()
  .refine(
    (rule) =>
      !rule.validUntil ||
      new Date(rule.validUntil).getTime() > new Date(rule.validFrom).getTime(),
    { message: 'validUntil must be after validFrom' },
  );
const previewSchema = z
  .object({
    productId: z.uuid(),
    variantId: z.uuid().nullable().optional(),
    quantity: z.number().int().positive().max(1_000_000),
  })
  .strict();
const publicPreviewSchema = z
  .object({
    albumSlug: z.string().trim().min(1).max(200),
    items: z.array(previewSchema).min(1).max(50),
  })
  .strict();
const adminPreviewSchema = z
  .object({
    pricingGroupId: z.uuid().nullable(),
    items: z.array(previewSchema).min(1).max(50),
  })
  .strict();

function validDateRange(from: Date, until: Date | null): boolean {
  return Number.isFinite(from.getTime()) && (!until || until > from);
}

async function createPricingRule(
  database: Database,
  input: {
    organizationId: string;
    adminUserId: string;
    pricingGroupId: string;
    productId: string;
    variantId: string | null;
    minQuantity: number;
    priceAmount: number;
    currency: string;
    validFrom: Date;
    validUntil: Date | null;
  },
): Promise<
  | 'missing'
  | 'overlap'
  | 'invalid-target'
  | typeof productPriceRules.$inferSelect
> {
  return database.transaction(async (transaction) => {
    const [group] = await transaction
      .select({ id: taxonomies.id })
      .from(taxonomies)
      .where(
        and(
          eq(taxonomies.id, input.pricingGroupId),
          eq(taxonomies.organizationId, input.organizationId),
          eq(taxonomies.type, 'pricing_group'),
        ),
      )
      .for('update')
      .limit(1);
    const [product] = await transaction
      .select({ id: products.id, currency: productVariants.currency })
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
          eq(products.id, input.productId),
          eq(products.organizationId, input.organizationId),
        ),
      )
      .limit(1);
    const [variant] = input.variantId
      ? await transaction
          .select({
            id: productVariants.id,
            productId: productVariants.productId,
            currency: productVariants.currency,
          })
          .from(productVariants)
          .where(eq(productVariants.id, input.variantId))
          .limit(1)
      : [];
    if (!group || !product) return 'missing';
    if (
      (input.variantId && (!variant || variant.productId !== product.id)) ||
      input.currency !== (variant?.currency ?? product.currency)
    )
      return 'invalid-target';
    const overlap = await transaction
      .select({ id: productPriceRules.id })
      .from(productPriceRules)
      .where(
        and(
          eq(productPriceRules.organizationId, input.organizationId),
          eq(productPriceRules.pricingGroupId, input.pricingGroupId),
          eq(productPriceRules.productId, input.productId),
          input.variantId
            ? eq(productPriceRules.variantId, input.variantId)
            : isNull(productPriceRules.variantId),
          eq(productPriceRules.minQuantity, input.minQuantity),
          input.validUntil
            ? lt(productPriceRules.validFrom, input.validUntil)
            : undefined,
          or(
            isNull(productPriceRules.validUntil),
            gt(productPriceRules.validUntil, input.validFrom),
          ),
        ),
      )
      .limit(1);
    if (overlap.length) return 'overlap';
    const [created] = await transaction
      .insert(productPriceRules)
      .values({
        organizationId: input.organizationId,
        pricingGroupId: input.pricingGroupId,
        productId: input.productId,
        variantId: input.variantId,
        minQuantity: input.minQuantity,
        priceAmount: input.priceAmount,
        currency: input.currency,
        validFrom: input.validFrom,
        validUntil: input.validUntil,
      })
      .returning();
    if (!created) throw new Error('Pricing rule was not created');
    await transaction.insert(auditLogs).values({
      organizationId: input.organizationId,
      adminUserId: input.adminUserId,
      action: 'pricing_rule.create',
      targetType: 'product',
      targetId: input.productId,
      summary: { pricingGroupId: input.pricingGroupId, ruleId: created.id },
    });
    return created;
  });
}

export function registerPricingRoutes(
  app: FastifyInstance,
  options: { appOrigin: string; database: Database },
): void {
  const { appOrigin, database } = options;

  app.get('/api/v1/admin/pricing-groups', async (request, reply) => {
    const admin = await requirePermission(
      request,
      reply,
      database,
      'album.read',
    );
    if (!admin) return;
    const groups = await database
      .select()
      .from(taxonomies)
      .where(
        and(
          eq(taxonomies.organizationId, admin.organizationId!),
          eq(taxonomies.type, 'pricing_group'),
        ),
      )
      .orderBy(taxonomies.name);
    reply.send({ data: groups });
  });

  app.post('/api/v1/admin/pricing-groups', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, appOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      database,
      'album.write',
    );
    if (!admin) return;
    const parsed = groupSchema.safeParse(request.body);
    if (!parsed.success) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.pricing.invalidGroup',
        requestId: request.id,
      });
      return;
    }
    const group = await database.transaction(async (transaction) => {
      const groupSlug =
        parsed.data.name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '') || `pg-${Date.now()}`;
      const [created] = await transaction
        .insert(taxonomies)
        .values({
          organizationId: admin.organizationId!,
          type: 'pricing_group',
          name: parsed.data.name,
          slug: groupSlug,
        })
        .onConflictDoNothing()
        .returning();
      if (!created) return null;
      await transaction.insert(auditLogs).values({
        organizationId: admin.organizationId,
        adminUserId: admin.id,
        action: 'pricing_group.create',
        targetType: 'pricing_group',
        targetId: created.id,
        summary: {},
      });
      return created;
    });
    if (!group) {
      sendLocalizedError(reply, {
        status: 409,
        code: 'CONFLICT',
        messageKey: 'api.pricing.groupExists',
        requestId: request.id,
      });
      return;
    }
    reply.code(201).send({ data: group });
  });

  app.get('/api/v1/admin/pricing-groups/:id/rules', async (request, reply) => {
    const admin = await requirePermission(
      request,
      reply,
      database,
      'album.read',
    );
    if (!admin) return;
    const groupId = parseUuidParam((request.params as { id?: string }).id);
    if (!groupId) {
      sendLocalizedError(reply, {
        status: 404,
        code: 'NOT_FOUND',
        messageKey: 'api.pricing.groupNotFound',
        requestId: request.id,
      });
      return;
    }
    const [group] = await database
      .select({ id: taxonomies.id })
      .from(taxonomies)
      .where(
        and(
          eq(taxonomies.id, groupId),
          eq(taxonomies.organizationId, admin.organizationId!),
          eq(taxonomies.type, 'pricing_group'),
        ),
      )
      .limit(1);
    if (!group) {
      sendLocalizedError(reply, {
        status: 404,
        code: 'NOT_FOUND',
        messageKey: 'api.pricing.groupNotFound',
        requestId: request.id,
      });
      return;
    }
    const rules = await database
      .select({
        id: productPriceRules.id,
        productId: productPriceRules.productId,
        productName: products.name,
        variantId: productPriceRules.variantId,
        variantName: productVariants.name,
        minQuantity: productPriceRules.minQuantity,
        priceAmount: productPriceRules.priceAmount,
        currency: productPriceRules.currency,
        validFrom: productPriceRules.validFrom,
        validUntil: productPriceRules.validUntil,
      })
      .from(productPriceRules)
      .innerJoin(products, eq(productPriceRules.productId, products.id))
      .leftJoin(
        productVariants,
        eq(productPriceRules.variantId, productVariants.id),
      )
      .where(
        and(
          eq(productPriceRules.pricingGroupId, groupId),
          eq(productPriceRules.organizationId, admin.organizationId!),
        ),
      );
    reply.send({ data: rules });
  });

  app.post('/api/v1/admin/pricing-groups/:id/rules', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, appOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      database,
      'album.write',
    );
    if (!admin) return;
    const groupId = parseUuidParam((request.params as { id?: string }).id);
    if (!groupId) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.pricing.invalidGroupId',
        requestId: request.id,
      });
      return;
    }
    const parsed = ruleSchema.safeParse(request.body);
    const validFrom = parsed.success ? new Date(parsed.data.validFrom) : null;
    const validUntil =
      parsed.success && parsed.data.validUntil
        ? new Date(parsed.data.validUntil)
        : null;
    if (
      !parsed.success ||
      !validFrom ||
      !validDateRange(validFrom, validUntil)
    ) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.pricing.invalidRule',
        requestId: request.id,
      });
      return;
    }
    const variantId = parsed.data.variantId ?? null;
    const created = await createPricingRule(database, {
      organizationId: admin.organizationId!,
      adminUserId: admin.id,
      pricingGroupId: groupId,
      productId: parsed.data.productId,
      variantId,
      minQuantity: parsed.data.minQuantity,
      priceAmount: parsed.data.priceAmount,
      currency: parsed.data.currency,
      validFrom,
      validUntil,
    });
    if (created === 'missing' || created === 'invalid-target') {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.pricing.invalidTarget',
        requestId: request.id,
      });
      return;
    }
    if (created === 'overlap') {
      sendLocalizedError(reply, {
        status: 409,
        code: 'CONFLICT',
        messageKey: 'api.pricing.ruleOverlap',
        requestId: request.id,
      });
      return;
    }
    reply.code(201).send({ data: created });
  });

  app.delete('/api/v1/admin/pricing-rules/:id', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, appOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      database,
      'album.write',
    );
    if (!admin) return;
    const ruleId = parseUuidParam((request.params as { id?: string }).id);
    if (!ruleId) {
      sendLocalizedError(reply, {
        status: 404,
        code: 'NOT_FOUND',
        messageKey: 'api.pricing.ruleNotFound',
        requestId: request.id,
      });
      return;
    }
    const deleted = await database.transaction(async (transaction) => {
      const [rule] = await transaction
        .delete(productPriceRules)
        .where(
          and(
            eq(productPriceRules.id, ruleId),
            eq(productPriceRules.organizationId, admin.organizationId!),
          ),
        )
        .returning({
          id: productPriceRules.id,
          productId: productPriceRules.productId,
        });
      if (!rule) return null;
      await transaction.insert(auditLogs).values({
        organizationId: admin.organizationId,
        adminUserId: admin.id,
        action: 'pricing_rule.delete',
        targetType: 'product',
        targetId: rule.productId,
        summary: { ruleId: rule.id },
      });
      return rule;
    });
    if (!deleted) {
      sendLocalizedError(reply, {
        status: 404,
        code: 'NOT_FOUND',
        messageKey: 'api.pricing.ruleNotFound',
        requestId: request.id,
      });
      return;
    }
    reply.send({ data: { ok: true } });
  });

  app.post('/api/v1/admin/pricing/preview', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, appOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      database,
      'album.read',
    );
    if (!admin) return;
    const parsed = adminPreviewSchema.safeParse(request.body);
    if (!parsed.success) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.pricing.invalidPreview',
        requestId: request.id,
      });
      return;
    }
    if (parsed.data.pricingGroupId) {
      const [group] = await database
        .select({ id: taxonomies.id })
        .from(taxonomies)
        .where(
          and(
            eq(taxonomies.id, parsed.data.pricingGroupId),
            eq(taxonomies.organizationId, admin.organizationId!),
            eq(taxonomies.type, 'pricing_group'),
          ),
        )
        .limit(1);
      if (!group) {
        sendLocalizedError(reply, {
          status: 404,
          code: 'NOT_FOUND',
          messageKey: 'api.pricing.groupNotFound',
          requestId: request.id,
        });
        return;
      }
    }
    try {
      const data = await quoteItems(database, {
        organizationId: admin.organizationId!,
        pricingGroupId: parsed.data.pricingGroupId,
        items: parsed.data.items,
        now: new Date(),
        // 后台一客一价预览允许针对草稿或已下架商品提前试算报价
        includeUnpublished: true,
      });
      reply.send({ data });
    } catch (error) {
      const meta = extractLocalizedErrorMeta(error);
      sendLocalizedError(reply, {
        status: 422,
        code: 'QUOTE_UNAVAILABLE',
        messageKey:
          error instanceof PricingQuoteError && meta.messageKey
            ? meta.messageKey
            : 'api.pricing.quoteUnavailable',
        params: meta.messageParams,
        requestId: request.id,
      });
    }
  });

  app.post('/api/v1/public/pricing/preview', async (request, reply) => {
    if (
      !enforceRequestRate(request, reply, 'public-pricing-preview', 30, 60_000)
    )
      return;
    const parsed = publicPreviewSchema.safeParse(request.body);
    if (!parsed.success) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.pricing.invalidPreview',
        requestId: request.id,
      });
      return;
    }
    const [album] = await database
      .select({
        id: albums.id,
        organizationId: albums.organizationId,
        status: albums.status,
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
      sendLocalizedError(reply, {
        status: 404,
        code: 'NOT_FOUND',
        messageKey: 'api.albums.notFound',
        requestId: request.id,
      });
      return;
    }
    const privateContext =
      album.visibility === 'private'
        ? await getPrivateAlbumPricingContext(database, request, album.id)
        : null;
    if (album.visibility !== 'public' && !privateContext) {
      sendLocalizedError(reply, {
        status: 404,
        code: 'NOT_FOUND',
        messageKey: 'api.albums.notFound',
        requestId: request.id,
      });
      return;
    }
    const pricingGroupId = privateContext?.pricingGroupId ?? null;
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
      sendLocalizedError(reply, {
        status: 404,
        code: 'NOT_FOUND',
        messageKey: 'api.products.notFound',
        requestId: request.id,
      });
      return;
    }
    try {
      const data = await quoteItems(database, {
        organizationId: album.organizationId,
        pricingGroupId,
        items: parsed.data.items,
        now: new Date(),
      });
      reply.send({ data });
    } catch (error) {
      const meta = extractLocalizedErrorMeta(error);
      sendLocalizedError(reply, {
        status: 422,
        code: 'QUOTE_UNAVAILABLE',
        messageKey:
          error instanceof PricingQuoteError && meta.messageKey
            ? meta.messageKey
            : 'api.pricing.quoteUnavailable',
        params: meta.messageParams,
        requestId: request.id,
      });
    }
  });
}

export async function quoteItems(
  database: Database,
  input: {
    organizationId: string;
    pricingGroupId: string | null;
    items: QuoteItemInput[];
    now: Date;
    includeUnpublished?: boolean;
  },
) {
  const productIds = [...new Set(input.items.map((item) => item.productId))];
  const productFilters = [
    inArray(products.id, productIds),
    eq(products.organizationId, input.organizationId),
    isNull(products.deletedAt),
  ];
  if (!input.includeUnpublished) {
    productFilters.push(eq(products.status, 'published'));
  }
  const productRows = await database
    .select()
    .from(products)
    .where(and(...productFilters));
  const productMap = new Map(
    productRows.map((product) => [product.id, product]),
  );
  const variantRows = productIds.length
    ? await database
        .select()
        .from(productVariants)
        .where(inArray(productVariants.productId, productIds))
    : [];
  const variantMap = new Map(
    variantRows.map((variant) => [variant.id, variant]),
  );
  const defaultVariantByProduct = new Map<
    string,
    (typeof variantRows)[number]
  >();
  for (const variant of variantRows) {
    const current = defaultVariantByProduct.get(variant.productId);
    if (!current || (variant.isDefault && !current.isDefault)) {
      defaultVariantByProduct.set(variant.productId, variant);
    }
  }
  const resolvedItems = input.items.map((item) => {
    const product = productMap.get(item.productId);
    const variant = item.variantId ? variantMap.get(item.variantId) : undefined;
    const defaultVariant = defaultVariantByProduct.get(item.productId);
    if (
      !product ||
      (item.variantId && (!variant || variant.productId !== product.id))
    ) {
      throw new PricingQuoteError('api.pricing.variantUnavailable');
    }
    const effectiveVariant = variant ?? defaultVariant;
    const minOrderQuantity = effectiveVariant?.minOrderQuantity ?? 1;
    return {
      ...item,
      product,
      variant,
      defaultVariant,
      minOrderQuantity,
      mixBatchRule: effectiveVariant?.mixBatchRule ?? null,
    };
  });
  validateMixBatchQuantities(
    resolvedItems.map((item) => ({
      productId: item.productId,
      variantId: item.variantId ?? null,
      quantity: item.quantity,
      minOrderQuantity: item.minOrderQuantity,
      mixBatchRule: item.mixBatchRule,
    })),
  );
  const productQuantities = new Map<string, number>();
  const variantQuantities = new Map<string, number>();
  for (const item of resolvedItems) {
    productQuantities.set(
      item.productId,
      (productQuantities.get(item.productId) ?? 0) + item.quantity,
    );
    if (item.variantId) {
      const key = JSON.stringify([item.productId, item.variantId]);
      variantQuantities.set(
        key,
        (variantQuantities.get(key) ?? 0) + item.quantity,
      );
    }
  }
  const rules = input.pricingGroupId
    ? await database
        .select()
        .from(productPriceRules)
        .where(
          and(
            eq(productPriceRules.organizationId, input.organizationId),
            eq(productPriceRules.pricingGroupId, input.pricingGroupId),
            inArray(productPriceRules.productId, productIds),
            lte(productPriceRules.validFrom, input.now),
            or(
              isNull(productPriceRules.validUntil),
              gt(productPriceRules.validUntil, input.now),
            ),
          ),
        )
    : [];
  const results = resolvedItems.map((item) => {
    const pricingQuantity = item.variantId
      ? (variantQuantities.get(
          JSON.stringify([item.productId, item.variantId]),
        ) ?? item.quantity)
      : item.quantity;
    const resolved = resolveUnitPrice({
      pricingGroupId: input.pricingGroupId,
      productId: item.productId,
      variantId: item.variantId ?? null,
      quantity: pricingQuantity,
      productQuantity: productQuantities.get(item.productId) ?? item.quantity,
      now: input.now,
      basePriceAmount:
        item.variant?.priceAmount ?? item.defaultVariant?.priceAmount ?? null,
      baseCurrency:
        item.variant?.currency ?? item.defaultVariant?.currency ?? 'USD',
      rules: rules as PriceRule[],
    });
    if (!resolved)
      throw new PricingQuoteError('api.pricing.noConfiguredPrice');
    const lineTotalAmount = resolved.priceAmount * item.quantity;
    if (!Number.isSafeInteger(lineTotalAmount)) {
      throw new PricingQuoteError('api.pricing.totalOutOfRange');
    }
    return {
      productId: item.productId,
      variantId: item.variantId ?? null,
      quantity: item.quantity,
      pricingQuantity,
      unitPriceAmount: resolved.priceAmount,
      lineTotalAmount,
      currency: resolved.currency,
      minQuantity: resolved.minQuantity,
    };
  });
  return { items: results };
}
