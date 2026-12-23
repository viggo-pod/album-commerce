import { createHash, randomBytes } from 'node:crypto';

import {
  SHORT_CODE_REGEX,
  appPaths,
  generateShortCode,
} from '@album-commerce/contracts';
import { hash, verify } from '@node-rs/argon2';
import { and, desc, eq, gt, inArray, isNotNull, isNull } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import {
  albumShareLinks,
  albums,
  auditLogs,
  taxonomies,
} from '../db/schema.js';
import { sendLocalizedError } from '../i18n/index.js';
import type { Database } from '../infra/database.js';
import { enforceRequestRate } from '../infra/request-rate-limit.js';
import { assertTrustedOrigin, requirePermission } from './auth.js';
import { albumNotExpired } from './album-lifecycle.js';
import { parseUuidParam } from './validation-helpers.js';

const ACCESS_COOKIE = 'album_share_access';
const ACCESS_SESSION_TOKEN_REGEX = /^[A-Za-z0-9_-]{43}$/;
const MAX_ACCESS_SESSION_TOKENS = 10;
const tokenHash = (token: string) =>
  createHash('sha256').update(token).digest('hex');

/** 解析多相册隔离会话 Cookie 中的合法访问令牌（兼容单令牌与 `.` 分隔多令牌）。 */
export function parseAccessSessionTokens(rawCookie: string | undefined): string[] {
  if (!rawCookie) return [];
  const seen = new Set<string>();
  const valid: string[] = [];
  for (const part of rawCookie.split('.')) {
    const trimmed = part.trim();
    if (ACCESS_SESSION_TOKEN_REGEX.test(trimmed) && !seen.has(trimmed)) {
      seen.add(trimmed);
      valid.push(trimmed);
    }
  }
  return valid.slice(-MAX_ACCESS_SESSION_TOKENS);
}

const createShareSchema = z
  .object({
    expiresAt: z.iso.datetime({ offset: true }),
    password: z.string().min(8).max(200).optional(),
    pricingGroupId: z.uuid().nullable().optional(),
  })
  .strict();

const redeemShareSchema = z
  .object({
    token: z.string().regex(SHORT_CODE_REGEX),
    password: z.string().max(200).optional(),
  })
  .strict();

function sendUnavailable(
  reply: FastifyReply,
  requestId: string,
): void {
  sendLocalizedError(reply, {
    status: 404,
    code: 'NOT_FOUND',
    messageKey: 'api.albums.notFound',
    requestId,
  });
}

async function recordUnknownAccessDenial(database: Database): Promise<void> {
  await database.insert(auditLogs).values({
    organizationId: null,
    adminUserId: null,
    action: 'album_share.access_denied',
    targetType: 'share_link',
    targetId: null,
    summary: { reason: 'invalid_link' },
  });
}

export async function hasPrivateAlbumAccess(
  database: Database,
  request: FastifyRequest,
  albumId: string,
): Promise<boolean> {
  return Boolean(
    await getPrivateAlbumPricingContext(database, request, albumId),
  );
}

export async function getPrivateAlbumPricingContext(
  database: Database,
  request: FastifyRequest,
  albumId: string,
): Promise<{ pricingGroupId: string | null } | null> {
  const sessionTokens = parseAccessSessionTokens(request.cookies?.[ACCESS_COOKIE]);
  if (sessionTokens.length === 0) return null;
  const sessionHashes = sessionTokens.map(tokenHash);
  const query = database
    .select({ pricingGroupId: albumShareLinks.pricingGroupId })
    .from(albumShareLinks)
    .innerJoin(albums, eq(albumShareLinks.albumId, albums.id))
    .where(
      and(
        sessionHashes.length === 1
          ? eq(albumShareLinks.accessSessionHash, sessionHashes[0]!)
          : inArray(albumShareLinks.accessSessionHash, sessionHashes),
        eq(albumShareLinks.albumId, albumId),
        isNotNull(albumShareLinks.redeemedAt),
        isNull(albumShareLinks.revokedAt),
        gt(albumShareLinks.expiresAt, new Date()),
        isNull(albums.deletedAt),
        eq(albums.status, 'published'),
        albumNotExpired(),
        eq(albums.visibility, 'private'),
      ),
    );
  const [link] = await (
    sessionHashes.length > 1
      ? query.orderBy(desc(albumShareLinks.redeemedAt)).limit(1)
      : query.limit(1)
  );
  return link ?? null;
}

export function registerPrivateAlbumShareRoutes(
  app: FastifyInstance,
  options: {
    appOrigin: string;
    cookieSecure: boolean;
    database: Database;
    publicBaseUrl: string;
    accessRateLimit?: { max: number; windowMs: number };
    rateLimitDiscriminatorHeader?: string;
  },
): void {
  const { appOrigin, cookieSecure, database, publicBaseUrl } = options;
  const accessRateLimit = options.accessRateLimit ?? {
    max: 10,
    windowMs: 60_000,
  };

  app.post('/api/v1/admin/albums/:id/share-links', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, appOrigin)) return;
    const admin = await requirePermission(
      request,
      reply,
      database,
      'album.write',
    );
    if (!admin) return;
    const albumId = parseUuidParam((request.params as { id?: string }).id);
    if (!albumId) {
      sendUnavailable(reply, request.id);
      return;
    }
    const parsed = createShareSchema.safeParse(request.body);
    const expiresAt = parsed.success ? new Date(parsed.data.expiresAt) : null;
    if (!parsed.success || !expiresAt || expiresAt <= new Date()) {
      sendLocalizedError(reply, {
        status: 400,
        code: 'VALIDATION_ERROR',
        messageKey: 'api.shares.invalidLink',
        requestId: request.id,
      });
      return;
    }
    // 私密分享短码严禁经 api_idempotency_records 持久化明文响应，每次创建仅内存生成并单次返回
    const secret = generateShortCode(6);
    const passwordHash = parsed.data.password
      ? await hash(parsed.data.password)
      : null;
    const created = await database.transaction(async (transaction) => {
      const [album] = await transaction
        .select({
          id: albums.id,
          status: albums.status,
          visibility: albums.visibility,
        })
        .from(albums)
        .where(
          and(
            eq(albums.id, albumId),
            eq(albums.organizationId, admin.organizationId!),
            isNull(albums.deletedAt),
            albumNotExpired(),
          ),
        )
        .for('update')
        .limit(1);
      if (
        !album ||
        album.status !== 'published' ||
        album.visibility !== 'private'
      ) {
        return null;
      }
      const pricingGroupId = parsed.data.pricingGroupId ?? null;
      if (pricingGroupId) {
        const [group] = await transaction
          .select({ id: taxonomies.id })
          .from(taxonomies)
          .where(
            and(
              eq(taxonomies.id, pricingGroupId),
              eq(taxonomies.organizationId, admin.organizationId!),
              eq(taxonomies.type, 'pricing_group'),
            ),
          )
          .limit(1);
        if (!group) return null;
      }
      const [link] = await transaction
        .insert(albumShareLinks)
        .values({
          organizationId: admin.organizationId!,
          albumId,
          pricingGroupId,
          tokenHash: tokenHash(secret),
          passwordHash,
          expiresAt,
          createdBy: admin.id,
        })
        .returning({
          id: albumShareLinks.id,
          expiresAt: albumShareLinks.expiresAt,
          createdAt: albumShareLinks.createdAt,
          pricingGroupId: albumShareLinks.pricingGroupId,
        });
      if (!link) throw new Error('Share link was not created');
      await transaction.insert(auditLogs).values({
        organizationId: admin.organizationId,
        adminUserId: admin.id,
        action: 'album_share.create',
        targetType: 'album',
        targetId: albumId,
        summary: {
          shareLinkId: link.id,
          expiresAt: link.expiresAt,
          passwordProtected: Boolean(parsed.data.password),
          pricingGroupId,
        },
      });
      return link;
    });
    if (!created) {
      sendUnavailable(reply, request.id);
      return;
    }
    reply.code(201).send({
      data: {
        ...created,
        passwordProtected: Boolean(parsed.data.password),
        shortCode: secret,
        url: `${publicBaseUrl.replace(/\/$/, '')}${appPaths.shortLink(secret)}`,
      },
    });
  });

  app.get('/api/v1/admin/albums/:id/share-links', async (request, reply) => {
    const admin = await requirePermission(
      request,
      reply,
      database,
      'album.read',
    );
    if (!admin) return;
    const albumId = parseUuidParam((request.params as { id?: string }).id);
    if (!albumId) {
      sendUnavailable(reply, request.id);
      return;
    }
    const [album] = await database
      .select({ id: albums.id })
      .from(albums)
      .where(
        and(
          eq(albums.id, albumId),
          eq(albums.organizationId, admin.organizationId!),
          isNull(albums.deletedAt),
        ),
      )
      .limit(1);
    if (!album) {
      sendUnavailable(reply, request.id);
      return;
    }
    const links = await database
      .select({
        id: albumShareLinks.id,
        expiresAt: albumShareLinks.expiresAt,
        createdAt: albumShareLinks.createdAt,
        redeemedAt: albumShareLinks.redeemedAt,
        revokedAt: albumShareLinks.revokedAt,
        passwordProtected: albumShareLinks.passwordHash,
        pricingGroupId: albumShareLinks.pricingGroupId,
      })
      .from(albumShareLinks)
      .where(
        and(
          eq(albumShareLinks.organizationId, admin.organizationId!),
          eq(albumShareLinks.albumId, albumId),
        ),
      );
    reply.send({
      data: links.map(({ passwordProtected, ...link }) => ({
        ...link,
        passwordProtected: Boolean(passwordProtected),
      })),
    });
  });

  app.delete(
    '/api/v1/admin/albums/:id/share-links/:shareLinkId',
    async (request, reply) => {
      if (!assertTrustedOrigin(request, reply, appOrigin)) return;
      const admin = await requirePermission(
        request,
        reply,
        database,
        'album.write',
      );
      if (!admin) return;
      const rawParams = request.params as {
        id?: string;
        shareLinkId?: string;
      };
      const albumId = parseUuidParam(rawParams.id);
      const shareLinkId = parseUuidParam(rawParams.shareLinkId);
      if (!albumId || !shareLinkId) {
        sendUnavailable(reply, request.id);
        return;
      }
      const revoked = await database.transaction(async (transaction) => {
        const [link] = await transaction
          .update(albumShareLinks)
          .set({ revokedAt: new Date() })
          .where(
            and(
              eq(albumShareLinks.id, shareLinkId),
              eq(albumShareLinks.albumId, albumId),
              eq(albumShareLinks.organizationId, admin.organizationId!),
              isNull(albumShareLinks.revokedAt),
            ),
          )
          .returning({ id: albumShareLinks.id });
        if (!link) return null;
        await transaction.insert(auditLogs).values({
          organizationId: admin.organizationId,
          adminUserId: admin.id,
          action: 'album_share.revoke',
          targetType: 'album',
          targetId: albumId,
          summary: { shareLinkId },
        });
        return link;
      });
      if (!revoked) {
        sendUnavailable(reply, request.id);
        return;
      }
      reply.send({ data: { ok: true } });
    },
  );

  app.post('/api/v1/public/share-link-access', async (request, reply) => {
    if (
      !enforceRequestRate(
        request,
        reply,
        'album-share-access',
        accessRateLimit.max,
        accessRateLimit.windowMs,
        options.rateLimitDiscriminatorHeader
          ? request.headers[options.rateLimitDiscriminatorHeader]
              ?.toString()
              .slice(0, 64)
          : undefined,
      )
    )
      return;
    const parsed = redeemShareSchema.safeParse(request.body);
    if (!parsed.success) {
      await recordUnknownAccessDenial(database);
      sendUnavailable(reply, request.id);
      return;
    }
    const now = new Date();
    const secret = randomBytes(32).toString('base64url');
    const existingTokens = parseAccessSessionTokens(
      request.cookies?.[ACCESS_COOKIE],
    );
    const result = await database.transaction(async (transaction) => {
      const [link] = await transaction
        .select()
        .from(albumShareLinks)
        .innerJoin(albums, eq(albumShareLinks.albumId, albums.id))
        .where(eq(albumShareLinks.tokenHash, tokenHash(parsed.data.token)))
        .for('update')
        .limit(1);
      const shareLink = link?.album_share_links;
      const album = link?.albums;
      if (!shareLink || !album) {
        await transaction.insert(auditLogs).values({
          organizationId: null,
          adminUserId: null,
          action: 'album_share.access_denied',
          targetType: 'share_link',
          targetId: null,
          summary: { reason: 'invalid_link' },
        });
        return null;
      }
      if (
        shareLink.expiresAt <= now ||
        shareLink.revokedAt ||
        shareLink.redeemedAt ||
        album.status !== 'published' ||
        album.visibility !== 'private' ||
        album.deletedAt ||
        (album.expiresAt !== null && album.expiresAt <= now)
      ) {
        await transaction.insert(auditLogs).values({
          organizationId: shareLink.organizationId,
          adminUserId: null,
          action: 'album_share.access_denied',
          targetType: 'album',
          targetId: album.id,
          summary: { shareLinkId: shareLink.id },
        });
        return null;
      }
      if (
        shareLink.passwordHash &&
        (!parsed.data.password ||
          !(await verify(shareLink.passwordHash, parsed.data.password)))
      ) {
        await transaction.insert(auditLogs).values({
          organizationId: shareLink.organizationId,
          adminUserId: null,
          action: 'album_share.access_denied',
          targetType: 'album',
          targetId: album.id,
          summary: { shareLinkId: shareLink.id },
        });
        return null;
      }
      await transaction
        .update(albumShareLinks)
        .set({ redeemedAt: now, accessSessionHash: tokenHash(secret) })
        .where(eq(albumShareLinks.id, shareLink.id));
      await transaction.insert(auditLogs).values({
        organizationId: shareLink.organizationId,
        adminUserId: null,
        action: 'album_share.access_granted',
        targetType: 'album',
        targetId: album.id,
        summary: { shareLinkId: shareLink.id },
      });

      const activeByHash = new Map<string, { albumId: string; expiresAt: Date }>();
      if (existingTokens.length > 0) {
        const activeRows = await transaction
          .select({
            albumId: albumShareLinks.albumId,
            accessSessionHash: albumShareLinks.accessSessionHash,
            expiresAt: albumShareLinks.expiresAt,
          })
          .from(albumShareLinks)
          .where(
            and(
              inArray(
                albumShareLinks.accessSessionHash,
                existingTokens.map(tokenHash),
              ),
              isNotNull(albumShareLinks.redeemedAt),
              isNull(albumShareLinks.revokedAt),
              gt(albumShareLinks.expiresAt, now),
            ),
          );
        for (const row of activeRows) {
          if (row.accessSessionHash) {
            activeByHash.set(row.accessSessionHash, {
              albumId: row.albumId,
              expiresAt: row.expiresAt,
            });
          }
        }
      }

      const survivingTokens: string[] = [];
      let maxExpiresAt = shareLink.expiresAt;
      for (const token of existingTokens) {
        const meta = activeByHash.get(tokenHash(token));
        if (!meta || meta.albumId === album.id) continue;
        survivingTokens.push(token);
        if (meta.expiresAt > maxExpiresAt) {
          maxExpiresAt = meta.expiresAt;
        }
      }

      const cookieValue = [...survivingTokens, secret]
        .slice(-MAX_ACCESS_SESSION_TOKENS)
        .join('.');

      return {
        albumSlug: album.slug,
        cookieValue,
        maxExpiresAt,
      };
    });
    if (!result) {
      sendUnavailable(reply, request.id);
      return;
    }
    reply.setCookie(ACCESS_COOKIE, result.cookieValue, {
      httpOnly: true,
      secure: cookieSecure,
      sameSite: 'lax',
      path: '/',
      maxAge: Math.max(
        1,
        Math.floor((result.maxExpiresAt.getTime() - now.getTime()) / 1000),
      ),
    });
    reply.send({ data: { slug: result.albumSlug } });
  });
}
