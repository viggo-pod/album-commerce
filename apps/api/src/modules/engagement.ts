import { createHash, randomBytes } from 'node:crypto';

import {
  resolveSocialContactAction,
  socialLinksSchema,
  type AdminReactionCounts,
  type PublicInteractionCounts,
  type SocialLinkItem,
} from '@album-commerce/contracts';
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import {
  albumItems,
  albums,
  analyticsEvents,
  auditLogs,
  comments,
  leads,
  media,
  newArrivalCampaigns,
  orders,
  productMedia,
  products,
  productVariants,
  reactions,
  storeSettings,
  visitors,
} from '../db/schema.js';
import type { Database } from '../infra/database.js';
import { mediaUrl } from './media.js';
import { sanitizeStoredSettingValue } from './settings.js';
import {
  resolveRequestLocale,
  sendLocalizedError,
  tApi,
  type ApiMessageKey,
  type ApiMessageParams,
} from '../i18n/index.js';
import { executeIdempotentMutation } from '../infra/idempotency.js';
import { assertTrustedOrigin, requirePermission } from './auth.js';
import { enforceRequestRate } from '../infra/request-rate-limit.js';
import type { TaskQueue } from '../infra/task-queue.js';
import { enqueueFeishuAlert } from './feishu-webhook.js';
import { isFeatureEnabled, type FeatureFlag } from './settings.js';
import { albumNotExpired } from './album-lifecycle.js';
import { canonicalPublicOrganizationId } from './public-organization.js';
import { hasPrivateAlbumAccess } from './private-album-shares.js';
import { parseUuidParam } from './validation-helpers.js';

const VISITOR_COOKIE = 'album_visitor';
const VISITOR_COOKIE_MAX_AGE_SECONDS = 90 * 24 * 60 * 60;
const visitorHash = (value: string) =>
  createHash('sha256').update(value).digest('hex');
export const targetSchema = z.enum(['album', 'product']);
const reactionSchema = z.object({
  value: z.enum(['like', 'dislike']).nullable(),
});
const booleanSchema = z.object({
  interested: z.boolean().optional(),
  favorite: z.boolean().optional(),
});
const commentSchema = z
  .object({
    targetType: targetSchema,
    targetId: z.uuid(),
    displayName: z.string().trim().min(1).max(80),
    body: z.string().trim().min(1).max(2_000),
  })
  .strict();
const eventSchema = z
  .object({
    eventType: z.enum([
      'album_view',
      'product_view',
      'search',
      'contact_click',
      'share_click',
      'download',
      'reaction',
      'favorite',
      'comment_submitted',
      'new_arrival_click',
    ]),
    targetType: z.enum(['album', 'product', 'media', 'store']).default('album'),
    targetId: z.uuid().nullable().optional(),
    channel: z.string().max(50).nullable().optional(),
    metadata: z.record(z.string(), z.unknown()).default({}),
  })
  .strict();

const commentRestoreParamsSchema = z.object({ id: z.uuid() });
const commentRestoreBodySchema = z.object({}).strict().optional();
const adminReactionsQuerySchema = z.object({
  reactionType: z
    .enum(['', 'like', 'dislike', 'interested', 'favorite'])
    .optional()
    .transform((value) => (value ? value : undefined)),
  targetType: z
    .enum(['', 'album', 'product'])
    .optional()
    .transform((value) => (value ? value : undefined)),
  cursor: z.string().trim().max(256).optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
  pageSize: z.coerce.number().int().min(1).max(50).optional(),
});

const reactionCursorPayloadSchema = z.object({
  u: z.iso.datetime({ offset: true }),
  c: z.iso.datetime({ offset: true }),
  id: z.uuid(),
});

function encodeReactionCursor(input: {
  updatedAt: string;
  createdAt: string;
  id: string;
}): string {
  return Buffer.from(
    JSON.stringify({ u: input.updatedAt, c: input.createdAt, id: input.id }),
    'utf8',
  ).toString('base64url');
}

function decodeReactionCursor(
  raw: string,
): { updatedAt: Date; createdAt: Date; id: string } | null {
  try {
    const parsed = reactionCursorPayloadSchema.safeParse(
      JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')),
    );
    if (!parsed.success) return null;
    return {
      updatedAt: new Date(parsed.data.u),
      createdAt: new Date(parsed.data.c),
      id: parsed.data.id,
    };
  } catch {
    return null;
  }
}

export function emptyAdminReactionCounts(): AdminReactionCounts {
  return { like: 0, dislike: 0, interested: 0, favorite: 0 };
}

/** 批量汇总商家端相册或商品的四项互动计数（含 dislike）。 */
export async function loadBatchAdminReactionCounts(
  database: Database,
  targetType: 'album' | 'product',
  targetIds: string[],
): Promise<Map<string, AdminReactionCounts>> {
  const result = new Map<string, AdminReactionCounts>();
  if (targetIds.length === 0) return result;
  const rows = await database
    .select({
      targetId: reactions.targetId,
      reactionType: reactions.reactionType,
      count: sql<number>`count(*)`,
    })
    .from(reactions)
    .where(
      and(
        eq(reactions.targetType, targetType),
        inArray(reactions.targetId, targetIds),
      ),
    )
    .groupBy(reactions.targetId, reactions.reactionType);
  for (const row of rows) {
    const counts = result.get(row.targetId) ?? emptyAdminReactionCounts();
    const numericCount = Number(row.count);
    if (
      row.reactionType === 'like' ||
      row.reactionType === 'dislike' ||
      row.reactionType === 'interested' ||
      row.reactionType === 'favorite'
    ) {
      counts[row.reactionType] = numericCount;
    }
    result.set(row.targetId, counts);
  }
  return result;
}

function sendError(
  reply: FastifyReply,
  status: number,
  code: string,
  messageKey: ApiMessageKey,
  params?: ApiMessageParams,
): void {
  sendLocalizedError(reply, { status, code, messageKey, params });
}

const FEATURE_LABEL_KEYS: Record<FeatureFlag, ApiMessageKey> = {
  comments: 'api.engagement.feature.comments',
  reactions: 'api.engagement.feature.reactions',
  analytics: 'api.engagement.feature.analytics',
  downloads: 'api.engagement.feature.downloads',
  stripePayment: 'api.engagement.feature.stripePayment',
  emailReceipt: 'api.engagement.feature.emailReceipt',
};

const CONTACT_CHANNEL_ALIASES: Record<string, string> = {
  whatsapp: 'whatsapp',
  phone: 'phone',
  email: 'email',
  custom: 'website',
};

function resolveConfiguredContactLink(
  rawSocialLinks: unknown,
  requestedChannel: string,
  socialIndex?: number,
): SocialLinkItem | null {
  const parsedLinks = socialLinksSchema.safeParse(rawSocialLinks);
  const links = parsedLinks.success ? parsedLinks.data : [];
  if (!links.length) return null;

  const requestedLower = requestedChannel.trim().toLowerCase();
  const normalizedAlias = CONTACT_CHANNEL_ALIASES[requestedLower] ?? requestedLower;

  if (socialIndex !== undefined) {
    const indexed = links[socialIndex];
    if (
      indexed &&
      (indexed.platform.toLowerCase() === requestedLower ||
        indexed.platform.toLowerCase() === normalizedAlias)
    ) {
      return indexed;
    }
  }

  return (
    links.find(
      (item) =>
        item.platform.toLowerCase() === requestedLower ||
        item.platform.toLowerCase() === normalizedAlias,
    ) ?? null
  );
}

// 只读查找当前访客 ID（不创建新访客记录、不签发 Cookie），用于公开 GET 查询避免空浏览写库
export async function findVisitorId(
  request: FastifyRequest,
  database: Database,
): Promise<string | null> {
  const value = request.cookies?.[VISITOR_COOKIE];
  if (!value || value.length > 200) return null;
  const keyHash = visitorHash(value);
  const [existing] = await database
    .select({ id: visitors.id })
    .from(visitors)
    .where(eq(visitors.visitorKeyHash, keyHash))
    .limit(1);
  return existing?.id ?? null;
}

export async function visitorFor(
  request: FastifyRequest,
  reply: FastifyReply,
  database: Database,
  cookieSecure: boolean,
): Promise<string | null> {
  const incomingValue = request.cookies?.[VISITOR_COOKIE];
  let value = incomingValue;
  if (!value || value.length > 200) {
    value = randomBytes(32).toString('base64url');
  }
  const keyHash = visitorHash(value);
  const [existing] = await database
    .select()
    .from(visitors)
    .where(eq(visitors.visitorKeyHash, keyHash))
    .limit(1);
  if (existing) {
    reply.setCookie(VISITOR_COOKIE, value, {
      httpOnly: true,
      secure: cookieSecure,
      sameSite: 'lax',
      path: '/',
      maxAge: VISITOR_COOKIE_MAX_AGE_SECONDS,
    });
    await database
      .update(visitors)
      .set({ lastSeenAt: new Date() })
      .where(eq(visitors.id, existing.id));
    return existing.id;
  }
  // 新建访客 ID 前执行按 IP 的滑动窗口防刷限流，防止频繁清缓存无限建号膨胀数据库
  if (!enforceRequestRate(request, reply, 'visitor-create-ip', 5, 60_000)) {
    return null;
  }
  reply.setCookie(VISITOR_COOKIE, value, {
    httpOnly: true,
    secure: cookieSecure,
    sameSite: 'lax',
    path: '/',
    maxAge: VISITOR_COOKIE_MAX_AGE_SECONDS,
  });
  const [created] = await database
    .insert(visitors)
    .values({ visitorKeyHash: keyHash })
    .onConflictDoNothing({ target: visitors.visitorKeyHash })
    .returning();
  if (created) return created.id;
  const [retry] = await database
    .select({ id: visitors.id })
    .from(visitors)
    .where(eq(visitors.visitorKeyHash, keyHash))
    .limit(1);
  if (!retry) throw new Error('Visitor identity was not created');
  return retry.id;
}

export async function publicTarget(
  database: Database,
  targetType: 'album' | 'product',
  targetId: string,
  request?: FastifyRequest,
): Promise<boolean> {
  return Boolean(
    await publicTargetOrganizationId(database, targetType, targetId, request),
  );
}

async function resolveAuthorizedAlbumOrganization(
  database: Database,
  rows: Array<{
    organizationId: string;
    albumId: string;
    visibility: string;
  }>,
  request?: FastifyRequest,
): Promise<string | null> {
  const publicRow = rows.find((row) => row.visibility === 'public');
  if (publicRow) return publicRow.organizationId;
  if (!request) return null;
  for (const row of rows) {
    if (
      row.visibility === 'private' &&
      (await hasPrivateAlbumAccess(database, request, row.albumId))
    ) {
      return row.organizationId;
    }
  }
  return null;
}

export async function publicTargetOrganizationId(
  database: Database,
  targetType: 'album' | 'product' | 'media',
  targetId: string | null | undefined,
  request?: FastifyRequest,
): Promise<string | null> {
  if (!targetId) return null;
  const canonicalOrganizationId = await canonicalPublicOrganizationId(database);
  if (!canonicalOrganizationId) return null;

  if (targetType === 'album') {
    const [row] = await database
      .select({
        organizationId: albums.organizationId,
        visibility: albums.visibility,
      })
      .from(albums)
      .where(
        and(
          eq(albums.id, targetId),
          eq(albums.status, 'published'),
          albumNotExpired(),
          inArray(albums.visibility, ['public', 'private']),
          eq(albums.organizationId, canonicalOrganizationId),
          isNull(albums.deletedAt),
        ),
      )
      .limit(1);
    if (!row) return null;
    if (row.visibility === 'public') return row.organizationId;
    return request && (await hasPrivateAlbumAccess(database, request, targetId))
      ? row.organizationId
      : null;
  }

  if (targetType === 'product') {
    const rows = await database
      .select({
        organizationId: products.organizationId,
        albumId: albums.id,
        visibility: albums.visibility,
      })
      .from(products)
      .innerJoin(albumItems, eq(albumItems.productId, products.id))
      .innerJoin(albums, eq(albumItems.albumId, albums.id))
      .where(
        and(
          eq(products.id, targetId),
          eq(products.status, 'published'),
          eq(products.organizationId, canonicalOrganizationId),
          isNull(products.deletedAt),
          eq(albums.status, 'published'),
          albumNotExpired(),
          inArray(albums.visibility, ['public', 'private']),
          eq(albums.organizationId, canonicalOrganizationId),
          isNull(albums.deletedAt),
          eq(products.organizationId, albums.organizationId),
        ),
      );
    return resolveAuthorizedAlbumOrganization(database, rows, request);
  }

  const rows = await database
    .select({
      organizationId: media.organizationId,
      albumId: albums.id,
      visibility: albums.visibility,
    })
    .from(media)
    .innerJoin(albumItems, eq(albumItems.mediaId, media.id))
    .innerJoin(albums, eq(albumItems.albumId, albums.id))
    .where(
      and(
        eq(media.id, targetId),
        eq(media.organizationId, canonicalOrganizationId),
        eq(albums.status, 'published'),
        albumNotExpired(),
        inArray(albums.visibility, ['public', 'private']),
        eq(albums.organizationId, canonicalOrganizationId),
        isNull(albums.deletedAt),
        eq(media.organizationId, albums.organizationId),
      ),
    );
  return resolveAuthorizedAlbumOrganization(database, rows, request);
}

/** 仅汇总允许向访客公开展示的互动计数（严格剥离 dislike）。 */
async function publicInteractionCounts(
  database: Database,
  targetType: 'album' | 'product',
  targetId: string,
): Promise<PublicInteractionCounts> {
  const rows = await database
    .select({
      reactionType: reactions.reactionType,
      count: sql<number>`count(*)`,
    })
    .from(reactions)
    .where(
      and(
        eq(reactions.targetType, targetType),
        eq(reactions.targetId, targetId),
        inArray(reactions.reactionType, ['like', 'interested', 'favorite']),
      ),
    )
    .groupBy(reactions.reactionType);
  const counts: PublicInteractionCounts = {
    like: 0,
    interested: 0,
    favorite: 0,
  };
  for (const row of rows) {
    if (
      row.reactionType === 'like' ||
      row.reactionType === 'interested' ||
      row.reactionType === 'favorite'
    ) {
      counts[row.reactionType] = Number(row.count);
    }
  }
  return counts;
}

async function reactionSummary(
  database: Database,
  targetType: 'album' | 'product',
  targetId: string,
  visitorId: string,
) {
  const [counts, [current]] = await Promise.all([
    publicInteractionCounts(database, targetType, targetId),
    database
      .select({ reactionType: reactions.reactionType })
      .from(reactions)
      .where(
        and(
          eq(reactions.visitorId, visitorId),
          eq(reactions.targetType, targetType),
          eq(reactions.targetId, targetId),
          inArray(reactions.reactionType, ['like', 'dislike']),
        ),
      )
      .limit(1),
  ]);
  return { value: current?.reactionType ?? null, counts };
}

export interface EngagementOptions {
  appOrigin: string;
  cookieSecure: boolean;
  database: Database;
  publicBaseUrl: string;
  taskQueue?: TaskQueue;
}

export function registerEngagementRoutes(
  app: FastifyInstance,
  options: EngagementOptions,
): void {
  const { database } = options;
  async function settingsForOrganization(organizationId: string | null) {
    const resolvedOrganizationId =
      organizationId ?? (await canonicalPublicOrganizationId(database));
    if (!resolvedOrganizationId) return {} as Record<string, unknown>;
    const rows = await database
      .select()
      .from(storeSettings)
      .where(eq(storeSettings.organizationId, resolvedOrganizationId));
    const sanitizedEntries: Array<[string, unknown]> = [];
    for (const row of rows) {
      const clean = sanitizeStoredSettingValue(row.key, row.value);
      if (clean !== undefined) {
        sanitizedEntries.push([row.key, clean]);
      }
    }
    return Object.fromEntries(sanitizedEntries) as Record<string, unknown>;
  }
  async function requireFeature(
    organizationId: string,
    feature: FeatureFlag,
    reply: FastifyReply,
  ): Promise<boolean> {
    if (await isFeatureEnabled(database, organizationId, feature)) return true;
    const locale = resolveRequestLocale(reply.request);
    sendError(reply, 403, 'FEATURE_DISABLED', 'api.engagement.featureDisabled', {
      feature: tApi(locale, FEATURE_LABEL_KEYS[feature]),
    });
    return false;
  }
  app.put(
    '/api/v1/public/reactions/:targetType/:targetId',
    async (request, reply) => {
      if (!enforceRequestRate(request, reply, 'reaction', 60, 60_000)) return;
      if (!assertTrustedOrigin(request, reply, options.appOrigin)) return;
      const targetType = (request.params as { targetType?: string }).targetType;
      const parsedTargetType = targetSchema.safeParse(targetType);
      const targetId = parseUuidParam((request.params as { targetId?: string }).targetId);
      const organizationId =
        parsedTargetType.success && targetId
          ? await publicTargetOrganizationId(
              database,
              parsedTargetType.data,
              targetId,
              request,
            )
          : null;
      if (!parsedTargetType.success || !targetId || !organizationId) {
        sendError(reply, 404, 'NOT_FOUND', 'api.engagement.targetNotFound');
        return;
      }
      if (!(await requireFeature(organizationId, 'reactions', reply)))
        return;
      const parsed = reactionSchema.safeParse(request.body);
      if (!parsed.success) {
        sendError(
          reply,
          400,
          'VALIDATION_ERROR',
          'api.engagement.invalidReaction',
        );
        return;
      }
      const visitorId = await visitorFor(
        request,
        reply,
        database,
        options.cookieSecure,
      );
      if (!visitorId) return;
      await database.transaction(async (transaction) => {
        await transaction
          .delete(reactions)
          .where(
            and(
              eq(reactions.visitorId, visitorId),
              eq(reactions.targetType, targetType as 'album' | 'product'),
              eq(reactions.targetId, targetId),
              inArray(reactions.reactionType, ['like', 'dislike']),
            ),
          );
        if (parsed.data.value)
          await transaction.insert(reactions).values({
            visitorId,
            targetType: targetType as 'album' | 'product',
            targetId,
            reactionType: parsed.data.value,
          });
      });
      reply.send({
        data: await reactionSummary(
          database,
          targetType as 'album' | 'product',
          targetId,
          visitorId,
        ),
      });
    },
  );

  app.get(
    '/api/v1/public/interaction-state/:targetType/:targetId',
    async (request, reply) => {
      const targetType = (request.params as { targetType?: string }).targetType;
      const parsedTargetType = targetSchema.safeParse(targetType);
      const targetId = parseUuidParam((request.params as { targetId?: string }).targetId);
      const organizationId =
        parsedTargetType.success && targetId
          ? await publicTargetOrganizationId(
              database,
              parsedTargetType.data,
              targetId,
              request,
            )
          : null;
      if (!parsedTargetType.success || !targetId || !organizationId) {
        sendError(reply, 404, 'NOT_FOUND', 'api.engagement.targetNotFound');
        return;
      }
      if (!(await requireFeature(organizationId, 'reactions', reply)))
        return;
      const counts = await publicInteractionCounts(
        database,
        parsedTargetType.data,
        targetId,
      );
      const visitorId = await findVisitorId(request, database);
      if (!visitorId) {
        reply.send({
          data: {
            reaction: null,
            interested: false,
            favorite: false,
            counts,
          },
        });
        return;
      }
      const rows = await database
        .select({ reactionType: reactions.reactionType })
        .from(reactions)
        .where(
          and(
            eq(reactions.visitorId, visitorId),
            eq(reactions.targetType, targetType as 'album' | 'product'),
            eq(reactions.targetId, targetId),
          ),
        );
      reply.send({
        data: {
          reaction:
            rows.find((row) => ['like', 'dislike'].includes(row.reactionType))
              ?.reactionType ?? null,
          interested: rows.some((row) => row.reactionType === 'interested'),
          favorite: rows.some((row) => row.reactionType === 'favorite'),
          counts,
        },
      });
    },
  );

  for (const [kind, reactionType] of [
    ['interests', 'interested'],
    ['favorites', 'favorite'],
  ] as const) {
    app.put(
      `/api/v1/public/${kind}/:targetType/:targetId`,
      async (request, reply) => {
        if (!enforceRequestRate(request, reply, kind, 60, 60_000)) return;
        if (!assertTrustedOrigin(request, reply, options.appOrigin)) return;
        const targetType = (request.params as { targetType?: string })
          .targetType;
        const parsedTargetType = targetSchema.safeParse(targetType);
        const targetId = parseUuidParam((request.params as { targetId?: string }).targetId);
        const organizationId =
          parsedTargetType.success && targetId
            ? await publicTargetOrganizationId(
                database,
                parsedTargetType.data,
                targetId,
                request,
              )
            : null;
        if (!parsedTargetType.success || !targetId || !organizationId) {
          sendError(reply, 404, 'NOT_FOUND', 'api.engagement.targetNotFound');
          return;
        }
        if (!(await requireFeature(organizationId, 'reactions', reply)))
          return;
        const parsed = booleanSchema.safeParse(request.body);
        const enabled =
          kind === 'interests'
            ? parsed.success && parsed.data.interested === true
            : parsed.success && parsed.data.favorite === true;
        if (!parsed.success) {
          sendError(
            reply,
            400,
            'VALIDATION_ERROR',
            'api.engagement.invalidInteraction',
          );
          return;
        }
        const visitorId = await visitorFor(
          request,
          reply,
          database,
          options.cookieSecure,
        );
        if (!visitorId) return;
        if (enabled) {
          const [createdReaction] = await database
            .insert(reactions)
            .values({
              visitorId,
              targetType: targetType as 'album' | 'product',
              targetId,
              reactionType,
            })
            .onConflictDoNothing()
            .returning({ id: reactions.id });
          if (
            createdReaction &&
            kind === 'favorites' &&
            (await isFeatureEnabled(database, organizationId, 'analytics'))
          ) {
            try {
              await database.insert(analyticsEvents).values({
                eventType: 'favorite',
                targetType: targetType as 'album' | 'product',
                targetId,
                organizationId,
                visitorId,
                metadata: {},
              });
            } catch (analyticsError) {
              request.log.warn(
                { analyticsError },
                'Favorite analytics write failed',
              );
            }
          }
        } else {
          await database
            .delete(reactions)
            .where(
              and(
                eq(reactions.visitorId, visitorId),
                eq(reactions.targetType, targetType as 'album' | 'product'),
                eq(reactions.targetId, targetId),
                eq(reactions.reactionType, reactionType),
              ),
            );
        }
        const counts = await publicInteractionCounts(
          database,
          targetType as 'album' | 'product',
          targetId,
        );
        reply.send({ data: { enabled, counts } });
      },
    );
  }

  app.get('/api/v1/public/favorites/products', async (request, reply) => {
    const [visitorId, organizationId] = await Promise.all([
      findVisitorId(request, database),
      canonicalPublicOrganizationId(database),
    ]);
    if (!visitorId || !organizationId) {
      reply.send({ data: { items: [] } });
      return;
    }
    const rows = await database
      .select({
        product: products,
        variant: productVariants,
        favoritedAt: reactions.createdAt,
      })
      .from(reactions)
      .innerJoin(products, eq(reactions.targetId, products.id))
      .leftJoin(
        productVariants,
        and(
          eq(productVariants.productId, products.id),
          eq(productVariants.isDefault, true),
        ),
      )
      .where(
        and(
          eq(reactions.visitorId, visitorId),
          eq(reactions.targetType, 'product'),
          eq(reactions.reactionType, 'favorite'),
          eq(products.organizationId, organizationId),
          eq(products.status, 'published'),
          isNull(products.deletedAt),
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
        ),
      )
      .orderBy(desc(reactions.createdAt))
      .limit(200);

    if (rows.length === 0) {
      reply.send({ data: { items: [] } });
      return;
    }

    const productIds = rows.map((row) => row.product.id);
    const galleryRows = await database
      .select({
        productId: productMedia.productId,
        role: productMedia.role,
        media: media,
      })
      .from(productMedia)
      .innerJoin(media, eq(productMedia.mediaId, media.id))
      .where(
        and(
          inArray(productMedia.productId, productIds),
          eq(media.organizationId, organizationId),
          eq(media.processingStatus, 'ready'),
          eq(media.publicationStatus, 'published'),
          isNull(media.deletedAt),
        ),
      )
      .orderBy(asc(productMedia.sortOrder));

    const coverByProductId = new Map<string, typeof media.$inferSelect>();
    for (const row of galleryRows) {
      const existing = coverByProductId.get(row.productId);
      if (!existing || row.role === 'cover') {
        coverByProductId.set(row.productId, row.media);
      }
    }

    reply.send({
      data: {
        items: rows.map(({ product, variant, favoritedAt }) => {
          const coverRow = coverByProductId.get(product.id);
          return {
            id: product.id,
            name: product.name,
            slug: product.slug,
            summary: product.summary,
            priceAmount: variant?.priceAmount ?? null,
            currency: variant?.currency ?? 'USD',
            availability: variant?.availability ?? ('available' as const),
            minOrderQuantity: variant?.minOrderQuantity ?? 1,
            itemNumber: variant?.itemNumber ?? null,
            cover: coverRow
              ? {
                  id: coverRow.id,
                  originalName: coverRow.originalName,
                  mimeType: coverRow.mimeType,
                  kind: coverRow.kind,
                  width: coverRow.width,
                  height: coverRow.height,
                  urls: {
                    original: mediaUrl(coverRow.id, 'original'),
                    thumbnail: mediaUrl(coverRow.id, 'thumbnail'),
                    medium: mediaUrl(coverRow.id, 'medium'),
                  },
                }
              : null,
            favoritedAt: favoritedAt.toISOString(),
          };
        }),
      },
    });
  });

  app.post('/api/v1/public/comments', async (request, reply) => {
    if (!enforceRequestRate(request, reply, 'comment', 5, 60_000)) return;
    if (!assertTrustedOrigin(request, reply, options.appOrigin)) return;
    const parsed = commentSchema.safeParse(request.body);
    const organizationId = parsed.success
      ? await publicTargetOrganizationId(
          database,
          parsed.data.targetType,
          parsed.data.targetId,
          request,
        )
      : null;
    if (!parsed.success || !organizationId) {
      sendError(reply, 400, 'VALIDATION_ERROR', 'api.engagement.invalidComment');
      return;
    }
    if (!(await requireFeature(organizationId, 'comments', reply)))
      return;
    const visitorId = await visitorFor(
      request,
      reply,
      database,
      options.cookieSecure,
    );
    if (!visitorId) return;
    await executeIdempotentMutation({
      database,
      request,
      reply,
      scope: `public.comment:${organizationId}`,
      payload: { ...parsed.data, visitorId },
      ttlMs: 10 * 60_000,
      run: async () => {
        const settings = await settingsForOrganization(organizationId);
        const autoPublish = settings.commentAutoPublish === true;
        const [created] = await database
          .insert(comments)
          .values({
            organizationId,
            ...parsed.data,
            visitorId,
            status: autoPublish ? 'approved' : 'pending',
          })
          .returning({ id: comments.id, status: comments.status });
        if (await isFeatureEnabled(database, organizationId, 'analytics')) {
          await database.insert(analyticsEvents).values({
            eventType: 'comment_submitted',
            targetType: parsed.data.targetType,
            targetId: parsed.data.targetId,
            organizationId,
            visitorId,
            metadata: {},
          });
        }
        if (created?.status === 'pending') {
          await enqueueFeishuAlert(options.taskQueue, organizationId, {
            eventType: 'comment.pending',
            entityId: created.id,
            text: `[Pending Comment] #${created.id.slice(0, 8)} (${parsed.data.targetType})`,
          }).catch(() => undefined);
        }
        return { statusCode: 201, body: { data: created } };
      },
    });
  });

  app.post('/api/v1/public/contact-clicks', async (request, reply) => {
    if (!enforceRequestRate(request, reply, 'contact', 30, 60_000)) return;
    if (!assertTrustedOrigin(request, reply, options.appOrigin)) return;
    const parsed = z
      .object({
        targetType: targetSchema,
        targetId: z.uuid().nullable().optional(),
        channel: z.string().trim().min(1).max(60),
        socialIndex: z.number().int().min(0).max(50).optional(),
      })
      .strict()
      .safeParse(request.body);
    if (!parsed.success) {
      sendError(
        reply,
        400,
        'VALIDATION_ERROR',
        'api.engagement.invalidContactTarget',
      );
      return;
    }
    const targetOrganizationId = parsed.data.targetId
      ? await publicTargetOrganizationId(
          database,
          parsed.data.targetType,
          parsed.data.targetId,
          request,
        )
      : await canonicalPublicOrganizationId(database);
    if (parsed.data.targetId && !targetOrganizationId) {
      sendError(
        reply,
        400,
        'VALIDATION_ERROR',
        'api.engagement.invalidContactTarget',
      );
      return;
    }
    const visitorId = await visitorFor(
      request,
      reply,
      database,
      options.cookieSecure,
    );
    if (!visitorId) return;
    const organizationId =
      targetOrganizationId ?? (await canonicalPublicOrganizationId(database));
    const settings = await settingsForOrganization(organizationId);
    const matchedLink = resolveConfiguredContactLink(
      settings.socialLinks,
      parsed.data.channel,
      parsed.data.socialIndex,
    );
    if (!matchedLink) {
      sendError(
        reply,
        400,
        'VALIDATION_ERROR',
        'api.engagement.contactChannelUnavailable',
      );
      return;
    }

    let targetName: string | undefined;
    let targetPath = parsed.data.targetId;
    if (parsed.data.targetType === 'product' && parsed.data.targetId) {
      const [product] = await database
        .select({ name: products.name, slug: products.slug })
        .from(products)
        .where(eq(products.id, parsed.data.targetId))
        .limit(1);
      targetName = product?.name;
      targetPath = product?.slug;
    } else if (parsed.data.targetType === 'album' && parsed.data.targetId) {
      const [album] = await database
        .select({ title: albums.title, slug: albums.slug })
        .from(albums)
        .where(eq(albums.id, parsed.data.targetId))
        .limit(1);
      targetName = album?.title;
      targetPath = album?.slug;
    }
    const whatsappPrefillText =
      matchedLink.platform === 'WhatsApp'
        ? [
            targetName,
            targetPath
              ? `${options.publicBaseUrl}/${parsed.data.targetType === 'album' ? 'albums' : 'products'}/${targetPath}`
              : options.publicBaseUrl,
          ]
            .filter(Boolean)
            .join(' — ')
        : undefined;
    const action = resolveSocialContactAction(matchedLink, whatsappPrefillText);
    if (!action) {
      sendError(
        reply,
        400,
        'VALIDATION_ERROR',
        'api.engagement.contactChannelUnavailable',
      );
      return;
    }
    if (
      organizationId &&
      (await isFeatureEnabled(database, organizationId, 'analytics'))
    ) {
      try {
        await database.insert(analyticsEvents).values({
          eventType: 'contact_click',
          targetType: parsed.data.targetType,
          targetId: parsed.data.targetId,
          organizationId,
          visitorId,
          channel: matchedLink.platform.slice(0, 50),
          metadata: { handleType: action.mode },
        });
      } catch (analyticsError) {
        request.log.warn({ analyticsError }, 'Contact analytics write failed');
      }
    }
    reply.send({
      data: {
        url: action.url,
        copyValue: action.copyValue ?? null,
        platform: matchedLink.platform,
      },
    });
  });

  app.post('/api/v1/public/events', async (request, reply) => {
    if (!enforceRequestRate(request, reply, 'event', 120, 60_000)) return;
    if (!assertTrustedOrigin(request, reply, options.appOrigin)) return;
    const parsed = eventSchema.safeParse(request.body);
    if (!parsed.success) {
      sendError(reply, 400, 'VALIDATION_ERROR', 'api.engagement.invalidEvent');
      return;
    }
    const isSearchEvent = parsed.data.eventType === 'search';
    const isNewArrivalClick = parsed.data.eventType === 'new_arrival_click';
    const hasValidCampaignMetadata =
      isNewArrivalClick &&
      z.uuid().safeParse(parsed.data.metadata?.campaignId).success;

    if (isSearchEvent) {
      if (
        parsed.data.targetType !== 'store' ||
        (parsed.data.targetId !== null && parsed.data.targetId !== undefined) ||
        Object.keys(parsed.data.metadata).length > 0
      ) {
        sendError(reply, 400, 'VALIDATION_ERROR', 'api.engagement.invalidEvent');
        return;
      }
    } else if (isNewArrivalClick) {
      const hasTargetId =
        parsed.data.targetId !== null && parsed.data.targetId !== undefined;
      const storeTargetValid =
        parsed.data.targetType === 'store' && !hasTargetId;
      const productTargetValid =
        parsed.data.targetType === 'product' && hasTargetId;
      if (!hasValidCampaignMetadata || (!storeTargetValid && !productTargetValid)) {
        sendError(reply, 400, 'VALIDATION_ERROR', 'api.engagement.invalidEvent');
        return;
      }
    } else if (parsed.data.targetType === 'store') {
      sendError(reply, 400, 'VALIDATION_ERROR', 'api.engagement.invalidEvent');
      return;
    }
    const visitorId = await visitorFor(
      request,
      reply,
      database,
      options.cookieSecure,
    );
    if (!visitorId) return;
    const organizationId =
      parsed.data.targetType === 'store'
        ? null
        : await publicTargetOrganizationId(
            database,
            parsed.data.targetType,
            parsed.data.targetId,
            request,
          );
    if (parsed.data.targetId && !organizationId) {
      sendError(
        reply,
        400,
        'VALIDATION_ERROR',
        'api.engagement.invalidEventTarget',
      );
      return;
    }
    const analyticsOrganizationId =
      organizationId ?? (await canonicalPublicOrganizationId(database));
    if (
      !analyticsOrganizationId ||
      !(await requireFeature(analyticsOrganizationId, 'analytics', reply))
    )
      return;
    await database.insert(analyticsEvents).values({
      ...parsed.data,
      organizationId: analyticsOrganizationId,
      visitorId,
      targetId: parsed.data.targetId ?? null,
      channel: parsed.data.channel ?? null,
    });
    if (parsed.data.eventType === 'new_arrival_click') {
      const campaignIdCheck = z
        .uuid()
        .safeParse(parsed.data.metadata?.campaignId);
      if (campaignIdCheck.success) {
        await database
          .update(newArrivalCampaigns)
          .set({ clickCount: sql`${newArrivalCampaigns.clickCount} + 1` })
          .where(
            and(
              eq(newArrivalCampaigns.id, campaignIdCheck.data),
              eq(newArrivalCampaigns.organizationId, analyticsOrganizationId),
            ),
          );
      }
    }
    reply.code(202).send({ data: { accepted: true } });
  });

  app.get(
    '/api/v1/public/comments/:targetType/:targetId',
    async (request, reply) => {
      const targetType = (request.params as { targetType?: string }).targetType;
      const parsedTargetType = targetSchema.safeParse(targetType);
      const targetId = parseUuidParam((request.params as { targetId?: string }).targetId);
      const organizationId =
        parsedTargetType.success && targetId
          ? await publicTargetOrganizationId(
              database,
              parsedTargetType.data,
              targetId,
              request,
            )
          : null;
      if (!parsedTargetType.success || !targetId || !organizationId) {
        sendError(reply, 404, 'NOT_FOUND', 'api.engagement.targetNotFound');
        return;
      }
      if (!(await requireFeature(organizationId, 'comments', reply)))
        return;
      const rows = await database
        .select({
          id: comments.id,
          displayName: comments.displayName,
          body: comments.body,
          createdAt: comments.createdAt,
        })
        .from(comments)
        .where(
          and(
            eq(comments.targetType, targetType as 'album' | 'product'),
            eq(comments.targetId, targetId),
            eq(comments.status, 'approved'),
          ),
        )
        .orderBy(desc(comments.createdAt))
        .limit(100);
      reply.send({ data: rows });
    },
  );

  app.get('/api/v1/admin/comments', async (request, reply) => {
    const admin = await requirePermission(
      request,
      reply,
      database,
      'album.write',
    );
    if (!admin) return;
    if (!(await requireFeature(admin.organizationId!, 'comments', reply)))
      return;
    const status = (request.query as { status?: string }).status;
    const filters =
      status && ['pending', 'approved', 'hidden', 'deleted'].includes(status)
        ? [
            eq(
              comments.status,
              status as 'pending' | 'approved' | 'hidden' | 'deleted',
            ),
          ]
        : [];
    reply.send({
      data: await database
        .select({
          id: comments.id,
          targetType: comments.targetType,
          targetId: comments.targetId,
          displayName: comments.displayName,
          body: comments.body,
          status: comments.status,
          createdAt: comments.createdAt,
          updatedAt: comments.updatedAt,
          targetTitle: sql<string | null>`CASE WHEN ${comments.targetType} = 'album' THEN ${albums.title} WHEN ${comments.targetType} = 'product' THEN ${products.name} ELSE NULL END`,
          targetSlug: sql<string | null>`CASE WHEN ${comments.targetType} = 'album' THEN ${albums.slug} WHEN ${comments.targetType} = 'product' THEN ${products.slug} ELSE NULL END`,
        })
        .from(comments)
        .leftJoin(
          albums,
          and(
            eq(comments.targetType, 'album'),
            eq(comments.targetId, albums.id),
          ),
        )
        .leftJoin(
          products,
          and(
            eq(comments.targetType, 'product'),
            eq(comments.targetId, products.id),
          ),
        )
        .where(
          and(
            ...(filters.length ? filters : []),
            eq(comments.organizationId, admin.organizationId!),
          ),
        )
        .orderBy(desc(comments.createdAt))
        .limit(100),
    });
  });

  for (const [action, status] of [
    ['approve', 'approved'],
    ['hide', 'hidden'],
  ] as const) {
    app.post(`/api/v1/admin/comments/:id/${action}`, async (request, reply) => {
      if (!assertTrustedOrigin(request, reply, options.appOrigin)) return;
      const admin = await requirePermission(
        request,
        reply,
        database,
        'album.write',
      );
      if (!admin) return;
      if (!(await requireFeature(admin.organizationId!, 'comments', reply)))
        return;
      const id = parseUuidParam((request.params as { id?: string }).id);
      if (!id) {
        sendError(reply, 404, 'NOT_FOUND', 'api.engagement.commentNotFound');
        return;
      }
      const [updated] = await database
        .update(comments)
        .set({ status, updatedAt: new Date() })
        .where(
          and(
            eq(comments.id, id),
            eq(comments.organizationId, admin.organizationId!),
          ),
        )
        .returning();
      if (!updated) {
        sendError(reply, 404, 'NOT_FOUND', 'api.engagement.commentNotFound');
        return;
      }
      await database.insert(auditLogs).values({
        organizationId: admin.organizationId,
        adminUserId: admin.id,
        action: `comment.${action}`,
        targetType: 'comment',
        targetId: id,
        summary: {},
      });
      reply.send({ data: updated });
    });
  }

  app.post('/api/v1/admin/comments/:id/restore', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, options.appOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      database,
      'album.write',
    );
    if (!admin) return;
    if (!(await requireFeature(admin.organizationId!, 'comments', reply)))
      return;
    const parsedParams = commentRestoreParamsSchema.safeParse(request.params);
    if (!parsedParams.success) {
      sendError(reply, 404, 'NOT_FOUND', 'api.engagement.commentNotFound');
      return;
    }
    const parsedBody = commentRestoreBodySchema.safeParse(request.body);
    if (!parsedBody.success) {
      sendError(reply, 400, 'VALIDATION_ERROR', 'api.engagement.invalidComment');
      return;
    }
    const id = parsedParams.data.id;
    const [current] = await database
      .select({ id: comments.id, status: comments.status })
      .from(comments)
      .where(
        and(
          eq(comments.id, id),
          eq(comments.organizationId, admin.organizationId!),
        ),
      )
      .limit(1);
    if (!current) {
      sendError(reply, 404, 'NOT_FOUND', 'api.engagement.commentNotFound');
      return;
    }
    if (current.status !== 'deleted') {
      sendError(
        reply,
        409,
        'INVALID_STATE',
        'api.engagement.commentNotDeleted',
      );
      return;
    }
    const [updated] = await database
      .update(comments)
      .set({ status: 'pending', updatedAt: new Date() })
      .where(
        and(
          eq(comments.id, id),
          eq(comments.organizationId, admin.organizationId!),
          eq(comments.status, 'deleted'),
        ),
      )
      .returning();
    if (!updated) {
      sendError(reply, 404, 'NOT_FOUND', 'api.engagement.commentNotFound');
      return;
    }
    await database.insert(auditLogs).values({
      organizationId: admin.organizationId,
      adminUserId: admin.id,
      action: 'comment.restore',
      targetType: 'comment',
      targetId: id,
      summary: { restoredFrom: 'deleted' },
    });
    reply.send({ data: updated });
  });

  app.delete('/api/v1/admin/comments/:id', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, options.appOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      database,
      'album.write',
    );
    if (!admin) return;
    if (!(await requireFeature(admin.organizationId!, 'comments', reply)))
      return;
    const id = parseUuidParam((request.params as { id?: string }).id);
    if (!id) {
      sendError(reply, 404, 'NOT_FOUND', 'api.engagement.commentNotFound');
      return;
    }
    const [updated] = await database
      .update(comments)
      .set({ status: 'deleted', updatedAt: new Date() })
      .where(
        and(
          eq(comments.id, id),
          eq(comments.organizationId, admin.organizationId!),
        ),
      )
      .returning({ id: comments.id });
    if (!updated) {
      sendError(reply, 404, 'NOT_FOUND', 'api.engagement.commentNotFound');
      return;
    }
    await database.insert(auditLogs).values({
      organizationId: admin.organizationId,
      adminUserId: admin.id,
      action: 'comment.delete',
      targetType: 'comment',
      targetId: id,
      summary: {},
    });
    reply.send({ data: { ok: true } });
  });

  app.get('/api/v1/admin/dashboard', async (request, reply) => {
    const admin = await requirePermission(
      request,
      reply,
      database,
      'album.read',
    );
    if (!admin) return;
    if (!(await requireFeature(admin.organizationId!, 'analytics', reply)))
      return;
    const [
      viewCount,
      contactCount,
      pendingCount,
      publishedProductCount,
      pendingOrderCount,
      newLeadCount,
      recentAlbums,
    ] = await Promise.all([
      database
        .select({ count: sql<number>`count(*)` })
        .from(analyticsEvents)
        .where(
          and(
            inArray(analyticsEvents.eventType, ['album_view', 'product_view']),
            eq(analyticsEvents.organizationId, admin.organizationId!),
          ),
        ),
      database
        .select({ count: sql<number>`count(*)` })
        .from(analyticsEvents)
        .where(
          and(
            eq(analyticsEvents.eventType, 'contact_click'),
            eq(analyticsEvents.organizationId, admin.organizationId!),
          ),
        ),
      database
        .select({ count: sql<number>`count(*)` })
        .from(comments)
        .where(
          and(
            eq(comments.status, 'pending'),
            eq(comments.organizationId, admin.organizationId!),
          ),
        ),
      database
        .select({ count: sql<number>`count(*)` })
        .from(products)
        .where(
          and(
            isNull(products.deletedAt),
            eq(products.status, 'published'),
            eq(products.organizationId, admin.organizationId!),
          ),
        ),
      database
        .select({ count: sql<number>`count(*)` })
        .from(orders)
        .where(
          and(
            eq(orders.status, 'submitted'),
            eq(orders.organizationId, admin.organizationId!),
          ),
        ),
      database
        .select({ count: sql<number>`count(*)` })
        .from(leads)
        .where(
          and(
            eq(leads.status, 'new'),
            eq(leads.organizationId, admin.organizationId!),
          ),
        ),
      database
        .select({
          id: albums.id,
          title: albums.title,
          slug: albums.slug,
          status: albums.status,
          updatedAt: albums.updatedAt,
        })
        .from(albums)
        .where(
          and(
            isNull(albums.deletedAt),
            eq(albums.organizationId, admin.organizationId!),
          ),
        )
        .orderBy(desc(albums.updatedAt))
        .limit(20),
    ]);
    reply.send({
      data: {
        totals: {
          totalViews: Number(viewCount[0]?.count ?? 0),
          contactClicks: Number(contactCount[0]?.count ?? 0),
          pendingComments: Number(pendingCount[0]?.count ?? 0),
          publishedProducts: Number(publishedProductCount[0]?.count ?? 0),
          pendingOrders: Number(pendingOrderCount[0]?.count ?? 0),
          newLeads: Number(newLeadCount[0]?.count ?? 0),
        },
        recentAlbums,
      },
    });
  });

  app.get('/api/v1/admin/reactions', async (request, reply) => {
    const admin = await requirePermission(
      request,
      reply,
      database,
      'album.read',
    );
    if (!admin) return;
    if (
      !enforceRequestRate(
        request,
        reply,
        'admin-reactions',
        120,
        60_000,
        admin.id,
        { keyBy: 'subject' },
      )
    )
      return;
    const parsedQuery = adminReactionsQuerySchema.safeParse(request.query);
    if (!parsedQuery.success) {
      sendError(
        reply,
        400,
        'VALIDATION_ERROR',
        'api.engagement.invalidInteraction',
      );
      return;
    }
    const { reactionType, targetType, cursor } = parsedQuery.data;
    const limit = parsedQuery.data.limit ?? parsedQuery.data.pageSize ?? 20;
    const decodedCursor = cursor ? decodeReactionCursor(cursor) : null;
    if (cursor && !decodedCursor) {
      sendError(
        reply,
        400,
        'VALIDATION_ERROR',
        'api.engagement.invalidInteraction',
      );
      return;
    }
    const albumJoinCond = and(
      eq(reactions.targetType, 'album'),
      eq(reactions.targetId, albums.id),
      eq(albums.organizationId, admin.organizationId!),
      isNull(albums.deletedAt),
    );
    const productJoinCond = and(
      eq(reactions.targetType, 'product'),
      eq(reactions.targetId, products.id),
      eq(products.organizationId, admin.organizationId!),
      isNull(products.deletedAt),
    );
    const baseOrgCond = or(isNotNull(albums.id), isNotNull(products.id))!;
    const targetOrgCond =
      targetType === 'album'
        ? isNotNull(albums.id)
        : targetType === 'product'
          ? isNotNull(products.id)
          : baseOrgCond;
    const filteredCond = reactionType
      ? and(targetOrgCond, eq(reactions.reactionType, reactionType))!
      : targetOrgCond;
    const cursorCond = decodedCursor
      ? sql`(${reactions.updatedAt}, ${reactions.createdAt}, ${reactions.id}) < (${decodedCursor.updatedAt.toISOString()}::timestamptz, ${decodedCursor.createdAt.toISOString()}::timestamptz, ${decodedCursor.id}::uuid)`
      : undefined;
    const listCond = cursorCond ? and(filteredCond, cursorCond)! : filteredCond;

    const [summaryRows, totalRows, fetchedRows] = await Promise.all([
      database
        .select({
          reactionType: reactions.reactionType,
          count: sql<number>`count(*)`,
        })
        .from(reactions)
        .leftJoin(albums, albumJoinCond)
        .leftJoin(products, productJoinCond)
        .where(baseOrgCond)
        .groupBy(reactions.reactionType),
      database
        .select({ total: sql<number>`count(*)` })
        .from(reactions)
        .leftJoin(albums, albumJoinCond)
        .leftJoin(products, productJoinCond)
        .where(filteredCond),
      database
        .select({
          id: reactions.id,
          visitorId: reactions.visitorId,
          targetType: reactions.targetType,
          targetId: reactions.targetId,
          reactionType: reactions.reactionType,
          createdAt: reactions.createdAt,
          updatedAt: reactions.updatedAt,
          albumTitle: albums.title,
          albumSlug: albums.slug,
          albumStatus: albums.status,
          albumVisibility: albums.visibility,
          albumCoverMediaId: albums.coverMediaId,
          productTitle: products.name,
          productSlug: products.slug,
          productStatus: products.status,
          productCoverMediaId: products.coverMediaId,
        })
        .from(reactions)
        .leftJoin(albums, albumJoinCond)
        .leftJoin(products, productJoinCond)
        .where(listCond)
        .orderBy(desc(reactions.updatedAt), desc(reactions.createdAt), desc(reactions.id))
        .limit(limit + 1),
    ]);

    const hasNext = fetchedRows.length > limit;
    const pagedRows = hasNext ? fetchedRows.slice(0, limit) : fetchedRows;
    const summary = { ...emptyAdminReactionCounts(), total: 0 };
    for (const row of summaryRows) {
      const numericCount = Number(row.count);
      if (
        row.reactionType === 'like' ||
        row.reactionType === 'dislike' ||
        row.reactionType === 'interested' ||
        row.reactionType === 'favorite'
      ) {
        summary[row.reactionType] = numericCount;
        summary.total += numericCount;
      }
    }
    const total = Number(totalRows[0]?.total ?? 0);
    const items = pagedRows.map((row) => {
      const isAlbum = row.targetType === 'album';
      return {
        id: row.id,
        reactionType: row.reactionType,
        targetType: row.targetType,
        targetId: row.targetId,
        targetTitle: (isAlbum ? row.albumTitle : row.productTitle) ?? '',
        targetSlug: (isAlbum ? row.albumSlug : row.productSlug) ?? null,
        targetStatus: (isAlbum ? row.albumStatus : row.productStatus) ?? null,
        targetVisibility: isAlbum ? (row.albumVisibility ?? null) : null,
        targetCoverMediaId:
          (isAlbum ? row.albumCoverMediaId : row.productCoverMediaId) ?? null,
        visitorTag: row.visitorId.slice(0, 8),
        createdAt: new Date(String(row.createdAt)).toISOString(),
        updatedAt: new Date(String(row.updatedAt)).toISOString(),
      };
    });
    const tail = items[items.length - 1];
    const nextCursor =
      hasNext && tail
        ? encodeReactionCursor({
            updatedAt: tail.updatedAt,
            createdAt: tail.createdAt,
            id: tail.id,
          })
        : null;

    reply.send({
      data: {
        items,
        meta: {
          limit,
          total,
          hasNext,
          nextCursor,
        },
        summary,
      },
    });
  });

  app.get('/api/v1/admin/analytics/summary', async (request, reply) => {
    const admin = await requirePermission(
      request,
      reply,
      database,
      'album.read',
    );
    if (!admin) return;
    if (
      !enforceRequestRate(
        request,
        reply,
        'analytics-summary',
        60,
        60_000,
        admin.id,
        { keyBy: 'subject' },
      )
    )
      return;
    if (!(await requireFeature(admin.organizationId!, 'analytics', reply)))
      return;
    const range =
      (request.query as { range?: string }).range === '30d' ? 30 : 7;
    const since = new Date(Date.now() - range * 24 * 60 * 60 * 1_000);
    const intentEventTypes = [
      'album_view',
      'product_view',
      'contact_click',
      'share_click',
      'download',
      'favorite',
    ];
    // 将分析与互动排行查询合并为并发查询：总计数由 dailyRows 归并，互动排行由 reactions 归并
    const [
      dailyRows,
      albumIntentRows,
      productIntentRows,
      albumReactionRows,
      productReactionRows,
    ] = await Promise.all([
      database
        .select({
          date: sql<string>`to_char(date_trunc('day', ${analyticsEvents.createdAt}), 'YYYY-MM-DD')`,
          eventType: analyticsEvents.eventType,
          count: sql<number>`count(*)`,
        })
        .from(analyticsEvents)
        .where(
          and(
            gte(analyticsEvents.createdAt, since),
            eq(analyticsEvents.organizationId, admin.organizationId!),
          ),
        )
        .groupBy(
          sql`date_trunc('day', ${analyticsEvents.createdAt})`,
          analyticsEvents.eventType,
        )
        .orderBy(sql`date_trunc('day', ${analyticsEvents.createdAt})`),
      database
        .select({
          targetId: albums.id,
          targetName: albums.title,
          eventType: analyticsEvents.eventType,
          count: sql<number>`count(*)`,
          lastIntentAt: sql<Date>`max(${analyticsEvents.createdAt})`,
        })
        .from(analyticsEvents)
        .innerJoin(
          albums,
          and(
            eq(analyticsEvents.targetId, albums.id),
            eq(analyticsEvents.targetType, 'album'),
          ),
        )
        .where(
          and(
            eq(analyticsEvents.organizationId, admin.organizationId!),
            gte(analyticsEvents.createdAt, since),
            inArray(analyticsEvents.eventType, intentEventTypes),
            isNull(albums.deletedAt),
            eq(albums.organizationId, admin.organizationId!),
          ),
        )
        .groupBy(albums.id, albums.title, analyticsEvents.eventType),
      database
        .select({
          targetId: products.id,
          targetName: products.name,
          eventType: analyticsEvents.eventType,
          count: sql<number>`count(*)`,
          lastIntentAt: sql<Date>`max(${analyticsEvents.createdAt})`,
        })
        .from(analyticsEvents)
        .innerJoin(
          products,
          and(
            eq(analyticsEvents.targetId, products.id),
            eq(analyticsEvents.targetType, 'product'),
          ),
        )
        .where(
          and(
            eq(analyticsEvents.organizationId, admin.organizationId!),
            gte(analyticsEvents.createdAt, since),
            inArray(analyticsEvents.eventType, intentEventTypes),
            isNull(products.deletedAt),
            eq(products.organizationId, admin.organizationId!),
          ),
        )
        .groupBy(products.id, products.name, analyticsEvents.eventType),
      database
        .select({
          targetId: albums.id,
          targetName: albums.title,
          reactionType: reactions.reactionType,
          count: sql<number>`count(*)`,
          lastReactionAt: sql<Date>`max(${reactions.updatedAt})`,
        })
        .from(reactions)
        .innerJoin(
          albums,
          and(
            eq(reactions.targetId, albums.id),
            eq(reactions.targetType, 'album'),
          ),
        )
        .where(
          and(
            gte(reactions.createdAt, since),
            isNull(albums.deletedAt),
            eq(albums.organizationId, admin.organizationId!),
          ),
        )
        .groupBy(albums.id, albums.title, reactions.reactionType),
      database
        .select({
          targetId: products.id,
          targetName: products.name,
          reactionType: reactions.reactionType,
          count: sql<number>`count(*)`,
          lastReactionAt: sql<Date>`max(${reactions.updatedAt})`,
        })
        .from(reactions)
        .innerJoin(
          products,
          and(
            eq(reactions.targetId, products.id),
            eq(reactions.targetType, 'product'),
          ),
        )
        .where(
          and(
            gte(reactions.createdAt, since),
            isNull(products.deletedAt),
            eq(products.organizationId, admin.organizationId!),
          ),
        )
        .groupBy(products.id, products.name, reactions.reactionType),
    ]);
    const counts: Record<string, number> = {};
    for (const row of dailyRows) {
      counts[row.eventType] = (counts[row.eventType] ?? 0) + Number(row.count);
    }
    const topAlbums = albumIntentRows
      .filter((row) => row.eventType === 'album_view')
      .map((row) => ({
        id: row.targetId,
        title: row.targetName,
        views: Number(row.count),
      }))
      .sort((left, right) => right.views - left.views)
      .slice(0, 20);
    const topProducts = productIntentRows
      .filter((row) => row.eventType === 'product_view')
      .map((row) => ({
        id: row.targetId,
        name: row.targetName,
        views: Number(row.count),
      }))
      .sort((left, right) => right.views - left.views)
      .slice(0, 20);
    const footprints = new Map<
      string,
      {
        targetType: 'album' | 'product';
        targetId: string;
        targetName: string;
        eventCounts: Record<string, number>;
        lastIntentAt: Date;
      }
    >();
    for (const row of [
      ...albumIntentRows.map((item) => ({
        ...item,
        targetType: 'album' as const,
      })),
      ...productIntentRows.map((item) => ({
        ...item,
        targetType: 'product' as const,
      })),
    ]) {
      const key = `${row.targetType}:${row.targetId}`;
      const lastIntentAt = new Date(String(row.lastIntentAt));
      const current = footprints.get(key) ?? {
        targetType: row.targetType,
        targetId: row.targetId,
        targetName: row.targetName,
        eventCounts: {},
        lastIntentAt,
      };
      current.eventCounts[row.eventType] = Number(row.count);
      if (lastIntentAt > current.lastIntentAt)
        current.lastIntentAt = lastIntentAt;
      footprints.set(key, current);
    }
    const reactionSummary = emptyAdminReactionCounts();
    const reactionTargets = new Map<
      string,
      {
        targetType: 'album' | 'product';
        targetId: string;
        targetName: string;
        counts: AdminReactionCounts;
        total: number;
        lastReactionAt: Date;
      }
    >();
    for (const row of [
      ...albumReactionRows.map((item) => ({
        ...item,
        targetType: 'album' as const,
      })),
      ...productReactionRows.map((item) => ({
        ...item,
        targetType: 'product' as const,
      })),
    ]) {
      if (
        row.reactionType !== 'like' &&
        row.reactionType !== 'dislike' &&
        row.reactionType !== 'interested' &&
        row.reactionType !== 'favorite'
      ) {
        continue;
      }
      const numericCount = Number(row.count);
      reactionSummary[row.reactionType] += numericCount;
      const key = `${row.targetType}:${row.targetId}`;
      const lastReactionAt = new Date(String(row.lastReactionAt));
      const current = reactionTargets.get(key) ?? {
        targetType: row.targetType,
        targetId: row.targetId,
        targetName: row.targetName,
        counts: emptyAdminReactionCounts(),
        total: 0,
        lastReactionAt,
      };
      current.counts[row.reactionType] += numericCount;
      current.total += numericCount;
      if (lastReactionAt > current.lastReactionAt) {
        current.lastReactionAt = lastReactionAt;
      }
      reactionTargets.set(key, current);
    }
    const topReactions = [...reactionTargets.values()]
      .sort(
        (left, right) =>
          right.total - left.total ||
          right.lastReactionAt.getTime() - left.lastReactionAt.getTime(),
      )
      .slice(0, 20)
      .map((row) => ({
        ...row,
        lastReactionAt: row.lastReactionAt.toISOString(),
      }));

    reply.send({
      data: {
        rangeDays: range,
        counts,
        reactionSummary,
        topReactions,
        daily: dailyRows.map((row) => ({
          date: row.date,
          eventType: row.eventType,
          count: Number(row.count),
        })),
        topAlbums,
        topProducts,
        footprints: [...footprints.values()]
          .sort(
            (left, right) =>
              right.lastIntentAt.getTime() - left.lastIntentAt.getTime(),
          )
          .slice(0, 20)
          .map((row) => ({
            ...row,
            lastIntentAt: row.lastIntentAt.toISOString(),
          })),
      },
    });
  });

  app.get('/api/v1/admin/audit-logs', async (request, reply) => {
    const admin = await requirePermission(
      request,
      reply,
      database,
      'organization.read',
    );
    if (!admin) return;
    reply.send({
      data: await database
        .select()
        .from(auditLogs)
        .where(
          or(
            eq(auditLogs.organizationId, admin.organizationId!),
            and(
              isNull(auditLogs.organizationId),
              eq(auditLogs.action, 'analytics.visitor_identities_purged'),
            ),
          ),
        )
        .orderBy(desc(auditLogs.createdAt))
        .limit(100),
    });
  });
}
