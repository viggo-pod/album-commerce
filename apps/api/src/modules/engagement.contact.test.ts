import { createHash } from 'node:crypto';
import cookie from '@fastify/cookie';
import { describe, expect, it, vi } from 'vitest';

import {
  albums,
  albumShareLinks,
  analyticsEvents,
  organizations,
  products,
  storeSettings,
  visitors,
} from '../db/schema.js';
import { buildApp } from '../app.js';
import type { Database } from '../infra/database.js';
import { registerEngagementRoutes } from './engagement.js';

function createQueryChain(rows: unknown[]) {
  const promise = Promise.resolve(rows);
  const chain: Record<string, unknown> = {
    from: () => chain,
    innerJoin: () => chain,
    where: () => chain,
    orderBy: () => chain,
    limit: () => promise,
    then: promise.then.bind(promise),
    catch: promise.catch.bind(promise),
  };
  return chain;
}

describe('contact-clicks dynamic channels and private share access', () => {
  const orgId = '00000000-0000-4000-8000-000000000001';
  const albumId = '11111111-1111-4111-8111-111111111111';
  const productId = '22222222-2222-4222-8222-222222222222';
  const shareToken = 'A'.repeat(43);
  const shareTokenHash = createHash('sha256').update(shareToken).digest('hex');

  function createMockDatabase(options: { allowShareCookie?: boolean } = {}) {
    const analyticsWrites: unknown[] = [];
    const database = {
      select: vi.fn().mockImplementation((projection?: Record<string, unknown>) => {
        const keys = projection ? Object.keys(projection) : [];
        return {
          from: (table: unknown) => {
            if (table === organizations) {
              return createQueryChain([{ id: orgId }]);
            }
            if (table === albums) {
              // canonicalPublicOrganizationId 查询只有 id 字段，target 校验包含 visibility 字段
              if (keys.includes('visibility')) {
                return createQueryChain([
                  { organizationId: orgId, visibility: 'private', title: 'Private Lookbook', slug: 'priv01' },
                ]);
              }
              return createQueryChain([
                { id: albumId, organizationId: orgId, title: 'Private Lookbook', slug: 'priv01' },
              ]);
            }
            if (table === albumShareLinks) {
              return createQueryChain(
                options.allowShareCookie
                  ? [{ pricingGroupId: null }]
                  : [],
              );
            }
            if (table === products) {
              if (keys.includes('visibility')) {
                return createQueryChain([
                  { organizationId: orgId, albumId, visibility: 'private' },
                ]);
              }
              return createQueryChain([{ name: 'Silk Coat', slug: 'silk01' }]);
            }
            if (table === visitors) {
              return createQueryChain([{ id: '33333333-3333-4333-8333-333333333333' }]);
            }
            if (table === storeSettings) {
              if (keys.includes('value')) {
                // featureFlags / analyticsRetentionDays 查询
                return createQueryChain([]);
              }
              return createQueryChain([
                {
                  key: 'socialLinks',
                  value: [
                    { platform: 'WhatsApp', handleOrUrl: '+61400000000' },
                    { platform: 'Phone', handleOrUrl: '+61 400 111 222' },
                    { platform: 'Email', handleOrUrl: 'hello@studio.test' },
                    { platform: 'WeChat', handleOrUrl: 'studio_wechat_id' },
                  ],
                },
              ]);
            }
            return createQueryChain([]);
          },
        };
      }),
      insert: vi.fn().mockImplementation((table: unknown) => ({
        values: (payload: unknown) => {
          if (table === analyticsEvents) analyticsWrites.push(payload);
          return {
            returning: () =>
              Promise.resolve([{ id: '44444444-4444-4444-8444-444444444444' }]),
          };
        },
      })),
      update: vi.fn().mockImplementation(() => ({
        set: () => ({
          where: () => Promise.resolve([]),
        }),
      })),
    };
    return {
      database: database as unknown as Database,
      analyticsWrites,
      shareTokenHash,
    };
  }

  it('returns localized error when private album share cookie is absent', async () => {
    const { database } = createMockDatabase({ allowShareCookie: false });
    const app = buildApp();
    await app.register(cookie);
    registerEngagementRoutes(app, {
      appOrigin: 'http://localhost:5173',
      cookieSecure: false,
      database,
      publicBaseUrl: 'https://shop.example.com',
    });

    const zhRes = await app.inject({
      method: 'POST',
      url: '/api/v1/public/contact-clicks',
      headers: {
        origin: 'http://localhost:5173',
        'accept-language': 'zh-CN',
      },
      payload: {
        targetType: 'album',
        targetId: albumId,
        channel: 'WhatsApp',
        socialIndex: 0,
      },
    });
    expect(zhRes.statusCode).toBe(400);
    expect(zhRes.json().error).toMatchObject({
      code: 'VALIDATION_ERROR',
      messageKey: 'api.engagement.invalidContactTarget',
      message: '联系目标无效或私密分享访问已失效',
    });

    const enRes = await app.inject({
      method: 'POST',
      url: '/api/v1/public/contact-clicks',
      headers: {
        origin: 'http://localhost:5173',
        'accept-language': 'en-US',
      },
      payload: {
        targetType: 'album',
        targetId: albumId,
        channel: 'WhatsApp',
        socialIndex: 0,
      },
    });
    expect(enRes.statusCode).toBe(400);
    expect(enRes.json().error).toMatchObject({
      code: 'VALIDATION_ERROR',
      messageKey: 'api.engagement.invalidContactTarget',
      message: 'Invalid contact target',
    });

    await app.close();
  });

  it('resolves dynamic channels and tracks clicks on authorized private shared albums and products', async () => {
    const { database, analyticsWrites } = createMockDatabase({
      allowShareCookie: true,
    });
    const app = buildApp();
    await app.register(cookie);
    registerEngagementRoutes(app, {
      appOrigin: 'http://localhost:5173',
      cookieSecure: false,
      database,
      publicBaseUrl: 'https://shop.example.com',
    });

    const cookieHeader = `album_share_access=${shareToken}`;

    const albumWhatsappRes = await app.inject({
      method: 'POST',
      url: '/api/v1/public/contact-clicks',
      headers: { origin: 'http://localhost:5173', cookie: cookieHeader },
      payload: {
        targetType: 'album',
        targetId: albumId,
        channel: 'WhatsApp',
        socialIndex: 0,
      },
    });
    expect(albumWhatsappRes.statusCode).toBe(200);
    expect(albumWhatsappRes.json().data.url).toContain('https://wa.me/61400000000?text=');

    const productPhoneRes = await app.inject({
      method: 'POST',
      url: '/api/v1/public/contact-clicks',
      headers: { origin: 'http://localhost:5173', cookie: cookieHeader },
      payload: {
        targetType: 'product',
        targetId: productId,
        channel: 'Phone',
        socialIndex: 1,
      },
    });
    expect(productPhoneRes.statusCode).toBe(200);
    expect(productPhoneRes.json().data.url).toBe('tel:+61400111222');

    const wechatHandleRes = await app.inject({
      method: 'POST',
      url: '/api/v1/public/contact-clicks',
      headers: { origin: 'http://localhost:5173', cookie: cookieHeader },
      payload: {
        targetType: 'album',
        targetId: albumId,
        channel: 'WeChat',
        socialIndex: 3,
      },
    });
    expect(wechatHandleRes.statusCode).toBe(200);
    expect(wechatHandleRes.json().data).toEqual({
      url: null,
      copyValue: 'studio_wechat_id',
      platform: 'WeChat',
    });

    expect(analyticsWrites).toHaveLength(3);
    await app.close();
  });

  it('accepts store-level new_arrival_click events with valid campaignId UUID and rejects malformed ones', async () => {
    const { database, analyticsWrites } = createMockDatabase();
    const app = buildApp();
    await app.register(cookie);
    registerEngagementRoutes(app, {
      appOrigin: 'http://localhost:5173',
      cookieSecure: false,
      database,
      publicBaseUrl: 'https://shop.example.com',
    });

    const validRes = await app.inject({
      method: 'POST',
      url: '/api/v1/public/events',
      headers: { origin: 'http://localhost:5173' },
      payload: {
        eventType: 'new_arrival_click',
        targetType: 'store',
        metadata: { campaignId: '55555555-5555-4555-8555-555555555555' },
      },
    });
    expect(validRes.statusCode).toBe(202);
    expect(analyticsWrites).toHaveLength(1);

    const invalidRes = await app.inject({
      method: 'POST',
      url: '/api/v1/public/events',
      headers: { origin: 'http://localhost:5173' },
      payload: {
        eventType: 'new_arrival_click',
        targetType: 'store',
        metadata: { campaignId: 'not-a-uuid' },
      },
    });
    expect(invalidRes.statusCode).toBe(400);
    await app.close();
  });
});
