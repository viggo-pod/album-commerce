import cookie from '@fastify/cookie';
import { describe, expect, it, vi } from 'vitest';

const { orgId, adminId, visitorId, albumId, productId } = vi.hoisted(() => ({
  orgId: '00000000-0000-4000-8000-000000000001',
  adminId: '00000000-0000-4000-8000-000000000002',
  visitorId: '33333333-3333-4333-8333-333333333333',
  albumId: '11111111-1111-4111-8111-111111111111',
  productId: '22222222-2222-4222-8222-222222222222',
}));

vi.mock('./auth.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./auth.js')>();
  return {
    ...actual,
    requirePermission: vi.fn().mockResolvedValue({
      id: adminId,
      organizationId: orgId,
      role: 'owner',
      displayName: 'Owner',
      email: 'owner@test.local',
    }),
  };
});

import { buildApp } from '../app.js';
import {
  albums,
  analyticsEvents,
  organizations,
  productMedia,
  reactions,
  storeSettings,
  visitors,
} from '../db/schema.js';
import type { Database } from '../infra/database.js';
import {
  emptyAdminReactionCounts,
  loadBatchAdminReactionCounts,
  registerEngagementRoutes,
} from './engagement.js';

function createChain(rows: unknown[]) {
  const promise = Promise.resolve(rows);
  const chain: Record<string, unknown> = {
    from: () => chain,
    innerJoin: () => chain,
    leftJoin: () => chain,
    where: () => chain,
    groupBy: () => chain,
    orderBy: () => chain,
    limit: () => chain,
    offset: () => promise,
    onConflictDoNothing: () => chain,
    returning: () => promise,
    then: promise.then.bind(promise),
    catch: promise.catch.bind(promise),
  };
  return chain;
}

describe('visitor reactions desensitization & admin perception', () => {
  it('hides dislike count in public interaction-state and reaction/interest/favorite mutations', async () => {
    const mockFetch = vi.fn();
    vi.stubGlobal('fetch', mockFetch);

    const groupedPublicRows = [
      { reactionType: 'like', count: 5 },
      { reactionType: 'interested', count: 3 },
      { reactionType: 'favorite', count: 2 },
    ];
    let hasVisitorCookie = false;

    const database = {
      select: vi.fn().mockImplementation((projection?: Record<string, unknown>) => {
        const keys = projection ? Object.keys(projection) : [];
        return {
          from: (table: unknown) => {
            if (table === organizations) {
              return createChain([{ id: orgId }]);
            }
            if (table === albums) {
              return createChain([{ organizationId: orgId, visibility: 'public' }]);
            }
            if (table === storeSettings) {
              return createChain([]);
            }
            if (table === visitors) {
              return createChain(hasVisitorCookie ? [{ id: visitorId }] : []);
            }
            if (table === reactions) {
              if (keys.includes('count')) {
                return createChain(groupedPublicRows);
              }
              return createChain([{ reactionType: 'dislike' }]);
            }
            return createChain([]);
          },
        };
      }),
      transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          delete: vi.fn().mockImplementation(() => createChain([])),
          insert: vi.fn().mockImplementation(() => ({
            values: () => createChain([]),
          })),
        };
        return fn(tx);
      }),
      insert: vi.fn().mockImplementation(() => ({
        values: () => createChain([{ id: '44444444-4444-4444-8444-444444444444' }]),
      })),
      delete: vi.fn().mockImplementation(() => createChain([])),
      update: vi.fn().mockImplementation(() => ({
        set: () => createChain([]),
      })),
    } as unknown as Database;

    const app = buildApp();
    await app.register(cookie);
    registerEngagementRoutes(app, {
      appOrigin: 'http://localhost:5173',
      cookieSecure: false,
      database,
      publicBaseUrl: 'https://shop.example.com',
    });

    const anonStateRes = await app.inject({
      method: 'GET',
      url: `/api/v1/public/interaction-state/album/${albumId}`,
    });
    expect(anonStateRes.statusCode).toBe(200);
    expect(anonStateRes.json().data).toEqual({
      reaction: null,
      interested: false,
      favorite: false,
      counts: { like: 5, interested: 3, favorite: 2 },
    });
    expect('dislike' in anonStateRes.json().data.counts).toBe(false);

    hasVisitorCookie = true;
    const visitorStateRes = await app.inject({
      method: 'GET',
      url: `/api/v1/public/interaction-state/album/${albumId}`,
      headers: { cookie: 'album_visitor=visitor-token-1' },
    });
    expect(visitorStateRes.statusCode).toBe(200);
    expect(visitorStateRes.json().data).toEqual({
      reaction: 'dislike',
      interested: false,
      favorite: false,
      counts: { like: 5, interested: 3, favorite: 2 },
    });
    expect('dislike' in visitorStateRes.json().data.counts).toBe(false);

    const putReactionRes = await app.inject({
      method: 'PUT',
      url: `/api/v1/public/reactions/album/${albumId}`,
      headers: {
        origin: 'http://localhost:5173',
        cookie: 'album_visitor=visitor-token-1',
      },
      payload: { value: 'dislike' },
    });
    expect(putReactionRes.statusCode).toBe(200);
    expect(putReactionRes.json().data.value).toBe('dislike');
    expect(putReactionRes.json().data.counts).toEqual({
      like: 5,
      interested: 3,
      favorite: 2,
    });
    expect('dislike' in putReactionRes.json().data.counts).toBe(false);

    const putInterestRes = await app.inject({
      method: 'PUT',
      url: `/api/v1/public/interests/album/${albumId}`,
      headers: {
        origin: 'http://localhost:5173',
        cookie: 'album_visitor=visitor-token-1',
      },
      payload: { interested: true },
    });
    expect(putInterestRes.statusCode).toBe(200);
    expect(putInterestRes.json().data).toEqual({
      enabled: true,
      counts: { like: 5, interested: 3, favorite: 2 },
    });
    expect('dislike' in putInterestRes.json().data.counts).toBe(false);

    const putFavoriteRes = await app.inject({
      method: 'PUT',
      url: `/api/v1/public/favorites/album/${albumId}`,
      headers: {
        origin: 'http://localhost:5173',
        cookie: 'album_visitor=visitor-token-1',
      },
      payload: { favorite: true },
    });
    expect(putFavoriteRes.statusCode).toBe(200);
    expect(putFavoriteRes.json().data).toEqual({
      enabled: true,
      counts: { like: 5, interested: 3, favorite: 2 },
    });
    expect('dislike' in putFavoriteRes.json().data.counts).toBe(false);

    // 飞书 Webhook 严禁在互动路径被调用
    expect(mockFetch).not.toHaveBeenCalled();

    vi.unstubAllGlobals();
    await app.close();
  });

  it('returns paginated reactions with dislike & ranking for admin endpoints', async () => {
    const now = new Date('2026-12-17T10:00:00.000Z');
    let analyticsReactionCall = 0;
    const database = {
      select: vi.fn().mockImplementation((projection?: Record<string, unknown>) => {
        const keys = projection ? Object.keys(projection) : [];
        return {
          from: (table: unknown) => {
            if (table === storeSettings) {
              return createChain([]);
            }
            if (table === reactions) {
              // admin/reactions summary
              if (keys.includes('reactionType') && keys.includes('count') && keys.length === 2) {
                return createChain([
                  { reactionType: 'like', count: 4 },
                  { reactionType: 'dislike', count: 2 },
                  { reactionType: 'interested', count: 3 },
                  { reactionType: 'favorite', count: 1 },
                ]);
              }
              // admin/reactions total
              if (keys.includes('total')) {
                return createChain([{ total: 1 }]);
              }
              // admin/reactions pagedRows
              if (keys.includes('visitorId')) {
                return createChain([
                  {
                    id: '55555555-5555-4555-8555-555555555555',
                    visitorId,
                    targetType: 'album',
                    targetId: albumId,
                    reactionType: 'dislike',
                    createdAt: now,
                    updatedAt: now,
                    albumTitle: 'Spring Collection',
                    albumSlug: 'spr001',
                    albumStatus: 'published',
                    albumVisibility: 'public',
                    albumCoverMediaId: null,
                    productTitle: null,
                    productSlug: null,
                    productStatus: null,
                    productCoverMediaId: null,
                  },
                ]);
              }
              // admin/analytics/summary reaction queries (1st = album, 2nd = product)
              if (keys.includes('lastReactionAt')) {
                analyticsReactionCall += 1;
                if (analyticsReactionCall === 1) {
                  return createChain([
                    {
                      targetId: albumId,
                      targetName: 'Spring Collection',
                      reactionType: 'dislike',
                      count: 2,
                      lastReactionAt: now,
                    },
                  ]);
                }
                return createChain([
                  {
                    targetId: productId,
                    targetName: 'Silk Coat',
                    reactionType: 'like',
                    count: 3,
                    lastReactionAt: now,
                  },
                ]);
              }
            }
            if (table === analyticsEvents) {
              return createChain([]);
            }
            return createChain([]);
          },
        };
      }),
    } as unknown as Database;

    const app = buildApp();
    await app.register(cookie);
    registerEngagementRoutes(app, {
      appOrigin: 'http://localhost:5173',
      cookieSecure: false,
      database,
      publicBaseUrl: 'https://shop.example.com',
    });

    const listRes = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/reactions?reactionType=dislike&targetType=album&limit=20',
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().data).toEqual({
      items: [
        {
          id: '55555555-5555-4555-8555-555555555555',
          reactionType: 'dislike',
          targetType: 'album',
          targetId: albumId,
          targetTitle: 'Spring Collection',
          targetSlug: 'spr001',
          targetStatus: 'published',
          targetVisibility: 'public',
          targetCoverMediaId: null,
          visitorTag: visitorId.slice(0, 8),
          createdAt: '2026-12-17T10:00:00.000Z',
          updatedAt: '2026-12-17T10:00:00.000Z',
        },
      ],
      meta: { limit: 20, total: 1, hasNext: false, nextCursor: null },
      summary: { like: 4, dislike: 2, interested: 3, favorite: 1, total: 10 },
    });

    const invalidCursorRes = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/reactions?cursor=not-a-valid-cursor',
    });
    expect(invalidCursorRes.statusCode).toBe(400);

    const analyticsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/analytics/summary?range=7d',
    });
    expect(analyticsRes.statusCode).toBe(200);
    expect(analyticsRes.json().data.reactionSummary).toEqual({
      like: 3,
      dislike: 2,
      interested: 0,
      favorite: 0,
    });
    expect(analyticsRes.json().data.topReactions).toEqual([
      {
        targetType: 'product',
        targetId: productId,
        targetName: 'Silk Coat',
        counts: { like: 3, dislike: 0, interested: 0, favorite: 0 },
        total: 3,
        lastReactionAt: '2026-12-17T10:00:00.000Z',
      },
      {
        targetType: 'album',
        targetId: albumId,
        targetName: 'Spring Collection',
        counts: { like: 0, dislike: 2, interested: 0, favorite: 0 },
        total: 2,
        lastReactionAt: '2026-12-17T10:00:00.000Z',
      },
    ]);

    const batchDb = {
      select: vi.fn().mockImplementation(() => ({
        from: () =>
          createChain([
            { targetId: productId, reactionType: 'like', count: 3 },
            { targetId: productId, reactionType: 'dislike', count: 1 },
          ]),
      })),
    } as unknown as Database;
    const batchMap = await loadBatchAdminReactionCounts(batchDb, 'product', [
      productId,
    ]);
    expect(batchMap.get(productId)).toEqual({
      like: 3,
      dislike: 1,
      interested: 0,
      favorite: 0,
    });
    expect(emptyAdminReactionCounts()).toEqual({
      like: 0,
      dislike: 0,
      interested: 0,
      favorite: 0,
    });

    await app.close();
  });

  it('lists current visitor favorited published products with cover image', async () => {
    const mediaId = '44444444-4444-4444-8444-444444444444';
    const favoritedAt = new Date('2026-12-17T11:00:00Z');
    const database = {
      select: vi.fn().mockImplementation(() => ({
        from: (table: unknown) => {
          if (table === visitors) return createChain([{ id: visitorId }]);
          if (table === organizations) return createChain([{ id: orgId }]);
          if (table === reactions) {
            return createChain([
              {
                product: {
                  id: productId,
                  name: 'Silk Coat',
                  slug: 'silk01',
                  summary: 'Luxury coat',
                },
                variant: {
                  priceAmount: 19900,
                  currency: 'USD',
                  availability: 'available',
                  minOrderQuantity: 2,
                  itemNumber: 'SC-01',
                },
                favoritedAt,
              },
            ]);
          }
          if (table === productMedia) {
            return createChain([
              {
                productId,
                role: 'cover',
                media: {
                  id: mediaId,
                  originalName: 'coat.webp',
                  mimeType: 'image/webp',
                  kind: 'image',
                  width: 800,
                  height: 800,
                },
              },
            ]);
          }
          return createChain([]);
        },
      })),
    } as unknown as Database;

    const app = buildApp();
    await app.register(cookie);
    registerEngagementRoutes(app, {
      appOrigin: 'http://localhost:5173',
      cookieSecure: false,
      database,
      publicBaseUrl: 'https://shop.example.com',
    });

    const anonymousRes = await app.inject({
      method: 'GET',
      url: '/api/v1/public/favorites/products',
    });
    expect(anonymousRes.statusCode).toBe(200);
    expect(anonymousRes.json()).toEqual({ data: { items: [] } });

    const authedRes = await app.inject({
      method: 'GET',
      url: '/api/v1/public/favorites/products',
      headers: { cookie: 'album_visitor=visitor-cookie-test' },
    });
    expect(authedRes.statusCode).toBe(200);
    expect(authedRes.json().data.items).toEqual([
      {
        id: productId,
        name: 'Silk Coat',
        slug: 'silk01',
        summary: 'Luxury coat',
        priceAmount: 19900,
        currency: 'USD',
        availability: 'available',
        minOrderQuantity: 2,
        itemNumber: 'SC-01',
        cover: {
          id: mediaId,
          originalName: 'coat.webp',
          mimeType: 'image/webp',
          kind: 'image',
          width: 800,
          height: 800,
          urls: {
            original: `/media/${mediaId}/original`,
            thumbnail: `/media/${mediaId}/thumbnail`,
            medium: `/media/${mediaId}/medium`,
          },
        },
        favoritedAt: '2026-12-17T11:00:00.000Z',
      },
    ]);

    await app.close();
  });
});
