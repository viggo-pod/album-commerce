import cookie from '@fastify/cookie';
import { describe, expect, it, vi } from 'vitest';

const { orgId, adminId } = vi.hoisted(() => ({
  orgId: '00000000-0000-4000-8000-000000000001',
  adminId: '00000000-0000-4000-8000-000000000002',
}));
const productId = '11111111-1111-4111-8111-111111111111';
const commentId = '22222222-2222-4222-8222-222222222222';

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
    requireApprovedOperation: vi.fn().mockResolvedValue(true),
  };
});

vi.mock('./settings.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./settings.js')>();
  return {
    ...actual,
    isFeatureEnabled: vi.fn().mockResolvedValue(true),
  };
});

import { buildApp } from '../app.js';
import {
  albums,
  auditLogs,
  comments,
  media,
  productMedia,
  products,
  recycleBinItems,
  storeSettings,
} from '../db/schema.js';
import type { Database } from '../infra/database.js';
import type { StorageAdapter } from '../infra/storage.js';
import { registerEngagementRoutes } from './engagement.js';
import { registerProductRoutes } from './products.js';
import { registerStorageLifecycleRoutes } from './storage-lifecycle.js';

function createChain(rows: unknown[]) {
  const promise = Promise.resolve(rows);
  const chain: Record<string, unknown> = {
    from: () => chain,
    innerJoin: () => chain,
    leftJoin: () => chain,
    where: () => chain,
    limit: () => chain,
    for: () => promise,
    set: () => chain,
    returning: () => promise,
    then: promise.then.bind(promise),
    catch: promise.catch.bind(promise),
  };
  return chain;
}

describe('P0/P1 lifecycle closure routes', () => {
  it('moves an archived product back to draft and records product.draft audit log', async () => {
    const auditWrites: unknown[] = [];
    const updatedProduct = {
      id: productId,
      organizationId: orgId,
      status: 'draft',
      firstPublishedAt: null,
    };

    const database = {
      transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          select: vi.fn().mockImplementation(() =>
            createChain([
              {
                id: productId,
                organizationId: orgId,
                status: 'archived',
                firstPublishedAt: null,
              },
            ]),
          ),
          update: vi.fn().mockImplementation((table: unknown) => {
            if (table === products) {
              return createChain([updatedProduct]);
            }
            return createChain([]);
          }),
        };
        return fn(tx);
      }),
      insert: vi.fn().mockImplementation((table: unknown) => ({
        values: vi.fn().mockImplementation(async (val: unknown) => {
          if (table === auditLogs) auditWrites.push(val);
          return [];
        }),
      })),
    } as unknown as Database;

    const app = buildApp();
    await app.register(cookie);
    registerProductRoutes(app, database, 'http://localhost:5173');

    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/products/${productId}/draft`,
      headers: { origin: 'http://localhost:5173' },
      payload: {},
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().data.status).toBe('draft');
    expect(auditWrites).toHaveLength(1);
    expect(auditWrites[0]).toMatchObject({
      action: 'product.draft',
      targetType: 'product',
      targetId: productId,
    });

    await app.close();
  });

  it('restores a deleted comment to pending and rejects non-deleted comments', async () => {
    let commentStatus: 'deleted' | 'approved' = 'deleted';
    const auditWrites: unknown[] = [];

    const database = {
      select: vi.fn().mockImplementation(() =>
        createChain([{ id: commentId, status: commentStatus }]),
      ),
      update: vi.fn().mockImplementation((table: unknown) => {
        if (table === comments) {
          return createChain([{ id: commentId, status: 'pending' }]);
        }
        return createChain([]);
      }),
      insert: vi.fn().mockImplementation((table: unknown) => ({
        values: vi.fn().mockImplementation(async (val: unknown) => {
          if (table === auditLogs) auditWrites.push(val);
          return [];
        }),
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

    const okRes = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/comments/${commentId}/restore`,
      headers: { origin: 'http://localhost:5173' },
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json().data.status).toBe('pending');
    expect(auditWrites).toHaveLength(1);
    expect(auditWrites[0]).toMatchObject({
      action: 'comment.restore',
      targetType: 'comment',
      targetId: commentId,
    });

    commentStatus = 'approved';
    const conflictRes = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/comments/${commentId}/restore`,
      headers: { origin: 'http://localhost:5173' },
    });
    expect(conflictRes.statusCode).toBe(409);
    expect(conflictRes.json().error.code).toBe('INVALID_STATE');

    const badBodyRes = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/comments/${commentId}/restore`,
      headers: { origin: 'http://localhost:5173' },
      payload: { unexpected: true },
    });
    expect(badBodyRes.statusCode).toBe(400);
    expect(badBodyRes.json().error.code).toBe('VALIDATION_ERROR');

    await app.close();
  });

  it('forces restored album, product, and media items from recycle bin into archived status', async () => {
    const futurePurgeAt = new Date(Date.now() + 86_400_000);
    const recycleIds = {
      album: '33333333-3333-4333-8333-333333333331',
      product: '33333333-3333-4333-8333-333333333332',
      media: '33333333-3333-4333-8333-333333333333',
    };
    const resourceIds = {
      album: '44444444-4444-4444-8444-444444444441',
      product: '44444444-4444-4444-8444-444444444442',
      media: '44444444-4444-4444-8444-444444444443',
    };

    for (const resourceType of ['album', 'product', 'media'] as const) {
      const updatePayloads: Array<{ table: unknown; values: unknown }> = [];
      const recycleRow = {
        id: recycleIds[resourceType],
        organizationId: orgId,
        resourceType,
        resourceId: resourceIds[resourceType],
        status: 'trashed',
        purgeAt: futurePurgeAt,
        originalState: {
          status: 'published',
          processingStatus: 'ready',
        },
      };

      const database = {
        transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
          let selectCall = 0;
          const tx = {
            execute: vi.fn().mockResolvedValue([]),
            select: vi.fn().mockImplementation(() => {
              selectCall += 1;
              if (selectCall === 1) {
                return createChain([recycleRow]);
              }
              if (resourceType === 'media') {
                return createChain([
                  {
                    id: resourceIds.media,
                    storageKey: 'org/media/asset/original.png',
                    kind: 'image',
                  },
                ]);
              }
              return createChain([]);
            }),
            update: vi.fn().mockImplementation((table: unknown) => ({
              set: (values: unknown) => {
                updatePayloads.push({ table, values });
                if (table === albums) {
                  return createChain([
                    { id: resourceIds.album, organizationId: orgId },
                  ]);
                }
                if (table === products) {
                  return createChain([{ id: resourceIds.product }]);
                }
                return createChain([]);
              },
            })),
            insert: vi.fn().mockImplementation(() => ({
              values: vi.fn().mockResolvedValue([]),
            })),
          };
          return fn(tx);
        }),
      } as unknown as Database;

      const storage = {
        exists: vi.fn().mockResolvedValue(true),
      } as unknown as StorageAdapter;

      const app = buildApp();
      await app.register(cookie);
      registerStorageLifecycleRoutes(app, {
        appOrigin: 'http://localhost:5173',
        database,
        mediaRoot: '/tmp/test-media',
        storage,
      });

      const res = await app.inject({
        method: 'POST',
        url: `/api/v1/admin/storage/recycle-bin/${recycleIds[resourceType]}/restore`,
        headers: { origin: 'http://localhost:5173' },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json().data).toMatchObject({
        id: resourceIds[resourceType],
        resourceType,
        status: 'archived',
      });

      const targetTable =
        resourceType === 'album'
          ? albums
          : resourceType === 'product'
            ? products
            : media;
      const resourceUpdate = updatePayloads.find(
        (entry) => entry.table === targetTable,
      );
      expect(resourceUpdate?.values).toMatchObject(
        resourceType === 'media'
          ? { publicationStatus: 'archived', deletedAt: null }
          : { status: 'archived', deletedAt: null },
      );
      const binUpdate = updatePayloads.find(
        (entry) => entry.table === recycleBinItems,
      );
      expect(binUpdate?.values).toMatchObject({ status: 'restored' });

      await app.close();
    }
  });

  it('cleans R2 public prefix when archiving a product via registerProductRoutes', async () => {
    const mediaId = '33333333-3333-4333-8333-333333333333';
    const deletePrefix = vi.fn().mockResolvedValue(undefined);
    const deleteObj = vi.fn().mockResolvedValue(undefined);
    const database = {
      select: vi.fn().mockImplementation((projection?: Record<string, unknown>) => ({
        from: (table: unknown) => {
          if (table === products) {
            if (
              projection &&
              'coverMediaId' in projection &&
              !('id' in projection) &&
              !('galleryMediaId' in projection)
            ) {
              return {
                where: () => Promise.resolve([{ coverMediaId: mediaId }]),
              };
            }
            return createChain([]);
          }
          if (table === productMedia) {
            return {
              where: () => Promise.resolve([]),
            };
          }
          if (table === media) {
            return createChain([
              {
                id: mediaId,
                organizationId: orgId,
                kind: 'image',
                storageKey: `media/${mediaId}/original.jpg`,
                publicationStatus: 'published',
                processingStatus: 'ready',
                deletedAt: null,
              },
            ]);
          }
          if (table === albums || table === storeSettings) {
            return createChain([]);
          }
          return createChain([]);
        },
      })),
      transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          select: vi.fn().mockImplementation(() =>
            createChain([
              {
                id: productId,
                organizationId: orgId,
                status: 'published',
                firstPublishedAt: new Date(),
              },
            ]),
          ),
          update: vi.fn().mockImplementation(() =>
            createChain([
              {
                id: productId,
                organizationId: orgId,
                status: 'archived',
              },
            ]),
          ),
        };
        return fn(tx);
      }),
      insert: vi.fn().mockImplementation(() => ({
        values: vi.fn().mockResolvedValue([]),
      })),
    } as unknown as Database;

    const storage = {
      exists: vi.fn().mockResolvedValue(false),
      copyObject: vi.fn().mockResolvedValue(undefined),
      delete: deleteObj,
      deletePrefix,
    } as unknown as StorageAdapter;

    const app = buildApp();
    await app.register(cookie);
    registerProductRoutes(app, database, 'http://localhost:5173', {
      storage,
      r2PublicWorkerOrigin: 'https://media.shop.test',
      publicBaseUrl: 'https://shop.test',
    });

    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/products/${productId}/archive`,
      headers: { origin: 'http://localhost:5173' },
      payload: {},
    });

    expect(res.statusCode).toBe(200);
    expect(deleteObj).toHaveBeenCalledWith(`public/media/${mediaId}/thumbnail.webp`);
    expect(deleteObj).toHaveBeenCalledWith(`public/media/${mediaId}/medium.webp`);
    expect(deletePrefix).toHaveBeenCalledWith(`public/media/${mediaId}`);

    await app.close();
  });
});
