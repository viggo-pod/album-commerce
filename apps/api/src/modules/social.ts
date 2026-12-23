import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  SHORT_USER_ID_REGEX,
  generateShortCode,
  socialLinksSchema,
  type SocialLinkItem,
} from '@album-commerce/contracts';
import { and, desc, eq, isNull } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  albums,
  socialProfiles,
  socialSavedAlbums,
} from '../db/schema.js';
import type { Database } from '../infra/database.js';
import {
  sendLocalizedError,
  type ApiMessageKey,
} from '../i18n/index.js';
import { enforceRequestRate } from '../infra/request-rate-limit.js';
import { albumNotExpired, loadBatchPublicAlbumItemCounts } from './album-lifecycle.js';
import { assertTrustedOrigin, requireTrustedAppOrigin } from './auth.js';
import { clearVisitorPushSubscriptions } from './notifications.js';
import { isSafePublicHttpUrl } from './validation-helpers.js';

interface SocialProfile {
  handle: string;
  displayName: string;
  socialLinks: SocialLinkItem[];
  createdAt: string;
}

interface SavedAlbumEntry {
  albumId?: string | null;
  slug: string;
  title: string;
  description: string;
  coverUrl: string | null;
  privateShare?: boolean;
  productCount?: number;
  mediaCount?: number;
  savedAt: string;
}

export interface AdminVisitorProfileSummary {
  handle: string;
  displayName: string;
  socialLinks: SocialLinkItem[];
  createdAt: string;
}

const COOKIE_NAME = 'ac_social_handle';
const VISITOR_COOKIE_NAME = 'album_visitor';
const SOCIAL_BACKUP_HMAC_CONTEXT = 'social-backup:v1:';
const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/i;

const MAX_SOCIAL_PROFILES = 5_000;
const MAX_SAVED_ALBUMS_PER_USER = 200;

/** 使用服务端密钥为 6 位社交 Handle 签发不可枚举的 HMAC-SHA256 备份恢复令牌（<handle>.<hmacHex>）。 */
export function signSocialBackupToken(handle: string, secret: string): string {
  const sig = createHmac('sha256', secret)
    .update(`${SOCIAL_BACKUP_HMAC_CONTEXT}${handle}`)
    .digest('hex');
  return `${handle}.${sig}`;
}

/** 严格校验 x-ac-social-handle-backup 请求头中的签名令牌，拒绝未签名明文 handle 与伪造签名。 */
export function verifySocialBackupToken(
  token: string,
  secret: string,
): string | undefined {
  const trimmed = token.trim();
  const dotIndex = trimmed.indexOf('.');
  if (dotIndex <= 0) return undefined;
  const handle = trimmed.slice(0, dotIndex);
  const sig = trimmed.slice(dotIndex + 1);
  if (!SHORT_USER_ID_REGEX.test(handle) || !SHA256_HEX_REGEX.test(sig)) {
    return undefined;
  }
  const expectedSig = createHmac('sha256', secret)
    .update(`${SOCIAL_BACKUP_HMAC_CONTEXT}${handle}`)
    .digest('hex');
  const actualBuf = Buffer.from(sig.toLowerCase(), 'utf8');
  const expectedBuf = Buffer.from(expectedSig.toLowerCase(), 'utf8');
  if (
    actualBuf.length !== expectedBuf.length ||
    !timingSafeEqual(actualBuf, expectedBuf)
  ) {
    return undefined;
  }
  return handle;
}

function buildNewProfile(handle?: string): SocialProfile {
  const cleanHandle = handle?.trim();
  const newHandle =
    cleanHandle && SHORT_USER_ID_REGEX.test(cleanHandle)
      ? cleanHandle
      : generateShortCode(6);
  // 默认昵称独立随机生成，避免将内部 handle 主键直接暴露给外部用户
  let displaySuffix = generateShortCode(6);
  if (displaySuffix === newHandle) {
    displaySuffix = generateShortCode(6);
  }
  return {
    handle: newHandle,
    displayName: `User.${displaySuffix}`,
    socialLinks: [],
    createdAt: new Date().toISOString(),
  };
}

interface SocialStore {
  hasProfile(handle: string): Promise<boolean>;
  getOrCreateProfile(handle?: string): Promise<SocialProfile>;
  saveProfile(profile: SocialProfile): Promise<void>;
  deleteProfile(handle: string): Promise<void>;
  getSavedAlbums(handle: string): Promise<SavedAlbumEntry[]>;
  saveAlbum(handle: string, entry: SavedAlbumEntry): Promise<SavedAlbumEntry[]>;
  removeSavedAlbum(handle: string, slug: string): Promise<SavedAlbumEntry[]>;
}

function createMemorySocialStore(): SocialStore {
  const profiles = new Map<string, SocialProfile>();
  const savedAlbums = new Map<string, SavedAlbumEntry[]>();

  function evictOldestIfFull() {
    while (profiles.size >= MAX_SOCIAL_PROFILES) {
      const oldest = profiles.keys().next().value;
      if (oldest === undefined) break;
      profiles.delete(oldest);
      savedAlbums.delete(oldest);
    }
  }

  return {
    async hasProfile(handle) {
      return profiles.has(handle);
    },
    async getOrCreateProfile(handle) {
      const cleanHandle = handle?.trim();
      if (cleanHandle && profiles.has(cleanHandle)) {
        const existing = profiles.get(cleanHandle)!;
        profiles.delete(cleanHandle);
        profiles.set(cleanHandle, existing);
        return existing;
      }
      evictOldestIfFull();
      const created = buildNewProfile(cleanHandle);
      profiles.set(created.handle, created);
      return created;
    },
    async saveProfile(profile) {
      profiles.set(profile.handle, profile);
    },
    async deleteProfile(handle) {
      profiles.delete(handle);
      savedAlbums.delete(handle);
    },
    async getSavedAlbums(handle) {
      return (savedAlbums.get(handle) ?? []).map((entry) => ({
        albumId: entry.albumId ?? null,
        privateShare: entry.privateShare ?? false,
        productCount: entry.productCount ?? 0,
        mediaCount: entry.mediaCount ?? 0,
        ...entry,
      }));
    },
    async saveAlbum(handle, entry) {
      const list = savedAlbums.get(handle) ?? [];
      const next = [entry, ...list.filter((item) => item.slug !== entry.slug)].slice(
        0,
        MAX_SAVED_ALBUMS_PER_USER,
      );
      savedAlbums.set(handle, next);
      return next;
    },
    async removeSavedAlbum(handle, slug) {
      const list = savedAlbums.get(handle) ?? [];
      const next = list.filter((item) => item.slug !== slug);
      savedAlbums.set(handle, next);
      return next;
    },
  };
}

function mapDbProfile(row: typeof socialProfiles.$inferSelect): SocialProfile {
  return {
    handle: row.handle,
    displayName: row.displayName,
    socialLinks: row.socialLinks ?? [],
    createdAt: row.createdAt.toISOString(),
  };
}

function createDatabaseSocialStore(database: Database): SocialStore {
  return {
    async hasProfile(handle) {
      const [row] = await database
        .select({ handle: socialProfiles.handle })
        .from(socialProfiles)
        .where(eq(socialProfiles.handle, handle))
        .limit(1);
      return Boolean(row);
    },
    async getOrCreateProfile(handle) {
      const cleanHandle = handle?.trim();
      if (cleanHandle) {
        const [existing] = await database
          .select()
          .from(socialProfiles)
          .where(eq(socialProfiles.handle, cleanHandle))
          .limit(1);
        if (existing) {
          return mapDbProfile(existing);
        }
      }
      const created = buildNewProfile(cleanHandle);
      await database
        .insert(socialProfiles)
        .values({
          handle: created.handle,
          displayName: created.displayName,
          socialLinks: created.socialLinks,
        })
        .onConflictDoNothing();
      const [persisted] = await database
        .select()
        .from(socialProfiles)
        .where(eq(socialProfiles.handle, created.handle))
        .limit(1);
      return persisted ? mapDbProfile(persisted) : created;
    },
    async saveProfile(profile) {
      await database
        .update(socialProfiles)
        .set({
          displayName: profile.displayName,
          socialLinks: profile.socialLinks,
        })
        .where(eq(socialProfiles.handle, profile.handle));
    },
    async deleteProfile(handle) {
      await database
        .delete(socialProfiles)
        .where(eq(socialProfiles.handle, handle));
    },
    async getSavedAlbums(handle) {
      const rows = await database
        .select({
          slug: socialSavedAlbums.slug,
          snapshotTitle: socialSavedAlbums.title,
          snapshotDescription: socialSavedAlbums.description,
          coverUrl: socialSavedAlbums.coverUrl,
          savedAt: socialSavedAlbums.savedAt,
          liveAlbumId: albums.id,
          liveTitle: albums.title,
          liveDescription: albums.description,
        })
        .from(socialSavedAlbums)
        .leftJoin(
          albums,
          and(
            eq(albums.slug, socialSavedAlbums.slug),
            eq(albums.status, 'published'),
            eq(albums.visibility, 'public'),
            albumNotExpired(),
            isNull(albums.deletedAt),
          ),
        )
        .where(eq(socialSavedAlbums.ownerHandle, handle))
        .orderBy(desc(socialSavedAlbums.savedAt))
        .limit(MAX_SAVED_ALBUMS_PER_USER);

      const liveAlbumIds = Array.from(
        new Set(
          rows
            .map((row) => row.liveAlbumId)
            .filter((value): value is string => Boolean(value)),
        ),
      );
      const countsByAlbumId = liveAlbumIds.length
        ? await loadBatchPublicAlbumItemCounts(database, liveAlbumIds)
        : new Map<string, { productCount: number; mediaCount: number }>();

      return rows.map((row) => {
        const counts = row.liveAlbumId
          ? countsByAlbumId.get(row.liveAlbumId)
          : undefined;
        return {
          albumId: row.liveAlbumId ?? null,
          slug: row.slug,
          title: (row.liveAlbumId ? row.liveTitle : null) ?? row.snapshotTitle,
          description:
            (row.liveAlbumId ? row.liveDescription : null) ??
            row.snapshotDescription,
          coverUrl: row.coverUrl,
          privateShare: false,
          productCount: counts?.productCount ?? 0,
          mediaCount: counts?.mediaCount ?? 0,
          savedAt: row.savedAt.toISOString(),
        };
      });
    },
    async saveAlbum(handle, entry) {
      await database
        .insert(socialSavedAlbums)
        .values({
          ownerHandle: handle,
          slug: entry.slug,
          title: entry.title,
          description: entry.description,
          coverUrl: entry.coverUrl,
          savedAt: new Date(entry.savedAt),
        })
        .onConflictDoUpdate({
          target: [socialSavedAlbums.ownerHandle, socialSavedAlbums.slug],
          set: {
            title: entry.title,
            description: entry.description,
            coverUrl: entry.coverUrl,
            savedAt: new Date(entry.savedAt),
          },
        });
      return this.getSavedAlbums(handle);
    },
    async removeSavedAlbum(handle, slug) {
      await database
        .delete(socialSavedAlbums)
        .where(
          and(
            eq(socialSavedAlbums.ownerHandle, handle),
            eq(socialSavedAlbums.slug, slug),
          ),
        );
      return this.getSavedAlbums(handle);
    },
  };
}

/** 供商家端客户通讯录查询站内已注册访客档案，按注册时间倒序返回。 */
export async function listSocialVisitorProfiles(
  database?: Database,
): Promise<AdminVisitorProfileSummary[]> {
  if (!database) return [];
  const rows = await database
    .select()
    .from(socialProfiles)
    .orderBy(desc(socialProfiles.createdAt));
  return rows.map((row) => ({
    handle: row.handle,
    displayName: row.displayName,
    socialLinks: row.socialLinks ?? [],
    createdAt: row.createdAt.toISOString(),
  }));
}

function readCookieValue(
  req: FastifyRequest,
  cookieName: string,
): string | undefined {
  const parsedCookie = (
    req as FastifyRequest & { cookies?: Record<string, string | undefined> }
  ).cookies?.[cookieName];
  if (parsedCookie) return parsedCookie;
  const raw = req.headers.cookie ?? '';
  for (const part of raw.split(';')) {
    const trimmed = part.trim();
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) continue;
    const k = trimmed.slice(0, eqIndex);
    const v = trimmed.slice(eqIndex + 1);
    if (k === cookieName && v) {
      try {
        return decodeURIComponent(v);
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

function readHandleFromCookie(
  req: FastifyRequest,
  backupSecret: string,
): string | undefined {
  const raw = readCookieValue(req, COOKIE_NAME);
  if (!raw) return undefined;
  return verifySocialBackupToken(raw, backupSecret);
}

async function readBackupHandleFromHeader(
  req: FastifyRequest,
  store: SocialStore,
  backupSecret: string,
): Promise<string | undefined> {
  const raw = req.headers['x-ac-social-handle-backup'];
  const candidate = Array.isArray(raw) ? raw[0] : raw;
  const trimmed = candidate?.trim();
  if (!trimmed) return undefined;
  // 严禁直接接受未签名的 6 位明文 handle，防止攻击者枚举全站 6 位 Base62 身份
  const verifiedHandle = verifySocialBackupToken(trimmed, backupSecret);
  if (verifiedHandle && (await store.hasProfile(verifiedHandle))) {
    return verifiedHandle;
  }
  return undefined;
}

async function resolveCurrentHandle(
  req: FastifyRequest,
  store: SocialStore,
  backupSecret: string,
): Promise<string | undefined> {
  return (
    readHandleFromCookie(req, backupSecret) ??
    (await readBackupHandleFromHeader(req, store, backupSecret))
  );
}

function sendSocialError(
  reply: FastifyReply,
  status: number,
  code: string,
  messageKey: ApiMessageKey,
  requestId: string,
) {
  return sendLocalizedError(reply, { status, code, messageKey, requestId });
}

function setHandleCookie(
  reply: FastifyReply,
  handle: string,
  backupSecret: string,
  cookieSecure = false,
): void {
  const secureFlag = cookieSecure ? '; Secure' : '';
  const signedToken = signSocialBackupToken(handle, backupSecret);
  reply.header(
    'Set-Cookie',
    `${COOKIE_NAME}=${encodeURIComponent(signedToken)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${secureFlag}`,
  );
}

const updateProfileSchema = z.object({
  displayName: z.string().trim().min(1).max(40).optional(),
  socialLinks: socialLinksSchema.optional(),
});

export function registerSocialRoutes(
  app: FastifyInstance,
  appOrigin?: string,
  cookieSecure = false,
  database?: Database,
  sessionSecret?: string,
): void {
  const trustedOrigin = requireTrustedAppOrigin(appOrigin);
  const backupSecret =
    sessionSecret?.trim() ||
    process.env.SESSION_SECRET?.trim() ||
    randomBytes(32).toString('hex');
  const store = database
    ? createDatabaseSocialStore(database)
    : createMemorySocialStore();

  // 获取或初始化当前访客站内身份（单店商家模式：不自动建立用户间好友联系）
  app.get('/api/v1/social/me', async (req, reply) => {
    if (!enforceRequestRate(req, reply, 'social-me', 120, 60_000)) return;
    const existing = await resolveCurrentHandle(req, store, backupSecret);
    if (
      (!existing || !(await store.hasProfile(existing))) &&
      !enforceRequestRate(req, reply, 'social-visitor-create', 5, 60_000)
    ) {
      return;
    }
    const me = await store.getOrCreateProfile(existing);
    setHandleCookie(reply, me.handle, backupSecret, cookieSecure);

    return {
      data: {
        profile: me,
        backupToken: signSocialBackupToken(me.handle, backupSecret),
      },
    };
  });

  // 更新个人资料与社媒名片外链卡片
  app.patch('/api/v1/social/me', async (req, reply) => {
    if (!assertTrustedOrigin(req, reply, trustedOrigin)) return;
    if (!enforceRequestRate(req, reply, 'social-profile-update', 30, 60_000)) return;
    const parsed = updateProfileSchema.safeParse(req.body);
    if (!parsed.success) {
      return sendSocialError(
        reply,
        400,
        'VALIDATION_ERROR',
        'api.social.invalidPayload',
        req.id,
      );
    }
    const me = await store.getOrCreateProfile(
      await resolveCurrentHandle(req, store, backupSecret),
    );
    setHandleCookie(reply, me.handle, backupSecret, cookieSecure);

    if (parsed.data.displayName !== undefined) {
      me.displayName = parsed.data.displayName;
    }
    if (parsed.data.socialLinks !== undefined) {
      me.socialLinks = parsed.data.socialLinks;
    }
    await store.saveProfile(me);
    return {
      data: {
        profile: me,
        backupToken: signSocialBackupToken(me.handle, backupSecret),
      },
    };
  });

  // 个人相册工作台：查看、独立转存与移除（联表实时相册文案，原相册被删回退快照）
  app.get('/api/v1/social/albums', async (req, reply) => {
    if (!enforceRequestRate(req, reply, 'social-albums-read', 120, 60_000)) return;
    const existing = await resolveCurrentHandle(req, store, backupSecret);
    if (!existing || !(await store.hasProfile(existing))) {
      return { data: { albums: [] } };
    }
    setHandleCookie(reply, existing, backupSecret, cookieSecure);
    return { data: { albums: await store.getSavedAlbums(existing) } };
  });

  app.post('/api/v1/social/albums', async (req, reply) => {
    if (!assertTrustedOrigin(req, reply, trustedOrigin)) return;
    if (!enforceRequestRate(req, reply, 'social-album-save', 30, 60_000)) return;
    const body = z
      .object({
        slug: z.string().trim().min(1).max(200),
        title: z.string().trim().min(1).max(200),
        description: z
          .string()
          .max(20_000)
          .transform((val) => val.slice(0, 1000))
          .optional(),
        coverUrl: z
          .string()
          .max(1000)
          .refine(
            (val) => val.startsWith('/media/') || isSafePublicHttpUrl(val),
            'Invalid cover URL',
          )
          .nullable()
          .optional(),
      })
      .safeParse(req.body);
    if (!body.success) {
      return sendSocialError(reply, 400, 'VALIDATION_ERROR', 'api.social.invalidAlbumPayload', req.id);
    }
    const me = await store.getOrCreateProfile(
      await resolveCurrentHandle(req, store, backupSecret),
    );
    setHandleCookie(reply, me.handle, backupSecret, cookieSecure);
    const entry: SavedAlbumEntry = {
      slug: body.data.slug,
      title: body.data.title,
      description: body.data.description ?? '',
      coverUrl: body.data.coverUrl ?? null,
      savedAt: new Date().toISOString(),
    };
    const next = await store.saveAlbum(me.handle, entry);
    return { data: { album: entry, albums: next } };
  });

  app.delete('/api/v1/social/albums/:slug', async (req, reply) => {
    if (!assertTrustedOrigin(req, reply, trustedOrigin)) return;
    const slug = (req.params as { slug?: string }).slug ?? '';
    const me = await store.getOrCreateProfile(
      await resolveCurrentHandle(req, store, backupSecret),
    );
    setHandleCookie(reply, me.handle, backupSecret, cookieSecure);
    const next = await store.removeSavedAlbum(me.handle, slug);
    return { data: { albums: next } };
  });

  // 自助导出个人数据（JSON）
  app.get('/api/v1/social/me/export', async (req, reply) => {
    if (!enforceRequestRate(req, reply, 'social-export', 30, 60_000)) return;
    const existing = await resolveCurrentHandle(req, store, backupSecret);
    if (
      (!existing || !(await store.hasProfile(existing))) &&
      !enforceRequestRate(req, reply, 'social-visitor-create', 5, 60_000)
    ) {
      return;
    }
    const me = await store.getOrCreateProfile(existing);
    setHandleCookie(reply, me.handle, backupSecret, cookieSecure);
    const albums = await store.getSavedAlbums(me.handle);
    return {
      data: {
        exportedAt: new Date().toISOString(),
        profile: me,
        savedAlbums: albums,
      },
    };
  });

  // 注销并删除站内身份（单事务原子级联清理本人社交档案与同会话 Cookie 对应的 Push 订阅，严禁跨表合并匿名访客与线索/订单档案）
  app.delete('/api/v1/social/me', async (req, reply) => {
    if (!assertTrustedOrigin(req, reply, trustedOrigin)) return;
    const existing = await resolveCurrentHandle(req, store, backupSecret);
    const visitorCookie = readCookieValue(req, VISITOR_COOKIE_NAME);
    const visitorKeyHash =
      visitorCookie && visitorCookie.length <= 200
        ? createHash('sha256').update(visitorCookie).digest('hex')
        : null;
    let pushSubscriptionsCleared = 0;
    if (database) {
      pushSubscriptionsCleared = await database.transaction(async (tx) => {
        if (existing) {
          await tx
            .delete(socialProfiles)
            .where(eq(socialProfiles.handle, existing));
        }
        if (visitorKeyHash) {
          return clearVisitorPushSubscriptions(tx, visitorKeyHash);
        }
        return 0;
      });
    } else if (existing) {
      await store.deleteProfile(existing);
    }
    const secureFlag = cookieSecure ? '; Secure' : '';
    reply.header('Set-Cookie', [
      `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureFlag}`,
      `${VISITOR_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureFlag}`,
    ]);
    return { data: { deleted: true, pushSubscriptionsCleared } };
  });
}
