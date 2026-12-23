import cookie from '@fastify/cookie';
import { describe, expect, it, vi } from 'vitest';

import { buildApp } from '../app.js';
import {
  albums,
  media,
  organizations,
  productMedia,
  products,
  shortLinks,
  storeSettings,
} from '../db/schema.js';
import type { Database } from '../infra/database.js';
import { registerShortLinkRoutes } from './short-links.js';

function createChain(rows: unknown[]) {
  const promise = Promise.resolve(rows);
  const chain: Record<string, unknown> = {
    from: () => chain,
    innerJoin: () => chain,
    leftJoin: () => chain,
    where: () => chain,
    orderBy: () => chain,
    limit: () => Promise.resolve(rows),
    then: promise.then.bind(promise),
    catch: promise.catch.bind(promise),
  };
  return chain;
}

describe('short links, anti-indexing robots & private chat OG preview', () => {
  const orgId = '00000000-0000-4000-8000-000000000001';
  const albumId = '00000000-0000-4000-8000-000000000010';
  const productId = '00000000-0000-4000-8000-000000000020';
  const coverId = '00000000-0000-4000-8000-000000000030';

  it('serves Disallow: / at /robots.txt and preserves ?entry=share on /to 302 for albums & products', async () => {
    const database = {
      select: vi.fn().mockImplementation((fields?: Record<string, unknown>) => {
        if (fields && 'code' in fields && 'targetType' in fields) {
          return createChain([
            { code: 'AbC123x', targetType: 'album', targetKey: 'spring-lookbook' },
          ]);
        }
        return createChain([{ id: orgId }]);
      }),
    } as unknown as Database;

    const app = buildApp();
    await app.register(cookie);
    registerShortLinkRoutes(app, {
      database,
      publicBaseUrl: 'https://shop.example.com',
    });

    const robotsRes = await app.inject({ method: 'GET', url: '/robots.txt' });
    expect(robotsRes.statusCode).toBe(200);
    expect(robotsRes.headers['x-robots-tag']).toBe('noindex, nofollow');
    expect(robotsRes.body).toBe('User-agent: *\nDisallow: /\n');

    const redirectAlbum = await app.inject({
      method: 'GET',
      url: '/to?code=AbC123x&lang=zh-CN',
    });
    expect(redirectAlbum.statusCode).toBe(302);
    expect(redirectAlbum.headers['x-robots-tag']).toBe('noindex, nofollow');
    expect(redirectAlbum.headers.location).toBe(
      'https://shop.example.com/albums/spring-lookbook?entry=share&lang=zh-CN',
    );

    const databaseProduct = {
      select: vi.fn().mockImplementation((fields?: Record<string, unknown>) => {
        if (fields && 'code' in fields && 'targetType' in fields) {
          return createChain([
            { code: 'PrD123y', targetType: 'product', targetKey: 'linen-shirt' },
          ]);
        }
        return createChain([{ id: orgId }]);
      }),
    } as unknown as Database;

    const appProduct = buildApp();
    await appProduct.register(cookie);
    registerShortLinkRoutes(appProduct, {
      database: databaseProduct,
      publicBaseUrl: 'https://shop.example.com',
    });
    const redirectProduct = await appProduct.inject({
      method: 'GET',
      url: '/to?code=PrD123y',
    });
    expect(redirectProduct.statusCode).toBe(302);
    expect(redirectProduct.headers.location).toBe(
      'https://shop.example.com/products/linen-shirt?entry=share',
    );

    await app.close();
    await appProduct.close();
  });

  it('injects escaped OG preview HTML for public albums/products and hides private or draft records', async () => {
    let publicAlbumFound = true;
    let publicProductFound = true;

    const database = {
      select: vi.fn().mockImplementation(() => {
        let currentTable: unknown;
        const chain: Record<string, unknown> = {
          from: (table: unknown) => {
            currentTable = table;
            return chain;
          },
          innerJoin: () => chain,
          leftJoin: () => chain,
          where: () => chain,
          orderBy: () => chain,
          limit: () => {
            if (currentTable === organizations) return Promise.resolve([{ id: orgId }]);
            if (currentTable === albums) {
              return Promise.resolve(
                publicAlbumFound
                  ? [
                      {
                        id: albumId,
                        organizationId: orgId,
                        slug: 'summer-drop',
                        title: 'Summer <Drop> & "Sun"',
                        description: 'Fresh linen pieces & accessories.',
                        coverMediaId: coverId,
                        status: 'published',
                        visibility: 'public',
                        deletedAt: null,
                        expiresAt: null,
                      },
                    ]
                  : [],
              );
            }
            if (currentTable === products) {
              return Promise.resolve(
                publicProductFound
                  ? [
                      {
                        id: productId,
                        organizationId: orgId,
                        slug: 'linen-coat',
                        name: 'Linen Coat',
                        summary: 'Breathable coastal linen coat',
                        description: 'Full description',
                        coverMediaId: null,
                        status: 'published',
                        deletedAt: null,
                        specification: null,
                      },
                    ]
                  : [],
              );
            }
            if (currentTable === productMedia || currentTable === media) {
              return Promise.resolve([{ id: coverId }]);
            }
            if (currentTable === storeSettings) {
              return Promise.resolve([
                { key: 'storeName', value: 'Studio Harbor' },
                { key: 'locale', value: 'en-US' },
              ]);
            }
            if (currentTable === shortLinks) {
              return Promise.resolve([]);
            }
            return Promise.resolve([]);
          },
          then: (resolve: (rows: unknown[]) => unknown) => {
            if (currentTable === storeSettings) {
              return Promise.resolve([{ key: 'storeName', value: 'Studio Harbor' }]).then(resolve);
            }
            return Promise.resolve([]).then(resolve);
          },
        };
        return chain;
      }),
    } as unknown as Database;

    const app = buildApp();
    await app.register(cookie);
    registerShortLinkRoutes(app, {
      database,
      publicBaseUrl: 'https://shop.example.com',
    });

    const albumRes = await app.inject({
      method: 'GET',
      url: '/albums/summer-drop',
    });
    expect(albumRes.statusCode).toBe(200);
    expect(albumRes.headers['x-robots-tag']).toBe('noindex, nofollow');
    expect(albumRes.headers['content-type']).toContain('text/html');
    expect(albumRes.body).toContain('<meta name="robots" content="noindex, nofollow" />');
    expect(albumRes.body).toContain(
      '<meta property="og:title" content="Summer &lt;Drop&gt; &amp; &quot;Sun&quot;" />',
    );
    expect(albumRes.body).toContain(
      `<meta property="og:image" content="https://shop.example.com/media/${coverId}/thumbnail" />`,
    );
    expect(albumRes.body).not.toContain('<script');

    const productRes = await app.inject({
      method: 'GET',
      url: '/products/linen-coat',
    });
    expect(productRes.statusCode).toBe(200);
    expect(productRes.body).toContain('<meta property="og:title" content="Linen Coat" />');
    expect(productRes.body).toContain(
      `<meta property="og:image" content="https://shop.example.com/media/${coverId}/thumbnail" />`,
    );

    publicAlbumFound = false;
    publicProductFound = false;
    const privateAlbumRes = await app.inject({
      method: 'GET',
      url: '/albums/secret-vip',
    });
    expect(privateAlbumRes.statusCode).toBe(404);
    expect(privateAlbumRes.headers['x-robots-tag']).toBe('noindex, nofollow');
    expect(privateAlbumRes.body).not.toContain('secret-vip');
    expect(privateAlbumRes.body).not.toContain(coverId);

    const hiddenProductRes = await app.inject({
      method: 'GET',
      url: '/products/draft-sku',
    });
    expect(hiddenProductRes.statusCode).toBe(404);
    expect(hiddenProductRes.body).not.toContain('draft-sku');

    await app.close();
  });

  it('rejects public short link creation for a published product not linked to any published public album', async () => {
    const database = {
      select: vi.fn().mockImplementation((fields?: Record<string, unknown>) => {
        if (fields && Object.keys(fields).length === 1 && 'id' in fields) {
          // 第一次查组织返回 orgId，随后查已公开相册挂载商品返回空（仅私密或未挂载）
          return createChain([]);
        }
        return createChain([]);
      }),
    } as unknown as Database;

    const app = buildApp();
    await app.register(cookie);
    registerShortLinkRoutes(app, {
      database,
      publicBaseUrl: 'https://shop.example.com',
    });

    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v1/public/short-links',
      payload: {
        targetType: 'product',
        targetKey: 'private-only-sku',
      },
    });
    expect(createRes.statusCode).toBe(404);

    await app.close();
  });
});
