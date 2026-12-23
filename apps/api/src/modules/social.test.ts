import { describe, expect, it, vi } from 'vitest';

import { buildApp } from '../app.js';
import {
  albumItems,
  pushSubscriptions,
  socialProfiles,
  socialSavedAlbums,
  visitors,
} from '../db/schema.js';
import type { Database } from '../infra/database.js';
import {
  registerSocialRoutes,
  signSocialBackupToken,
  verifySocialBackupToken,
} from './social.js';

describe('social routes', () => {
  it('handles malformed social handle cookie gracefully and sets cookie on export', async () => {
    const app = buildApp();
    registerSocialRoutes(app, 'http://localhost:5173', false);

    // 非法百分号编码 Cookie 不应抛出 URIError 导致 500
    const meRes = await app.inject({
      method: 'GET',
      url: '/api/v1/social/me',
      headers: { cookie: 'ac_social_handle=%E0%A4%A' },
    });
    expect(meRes.statusCode).toBe(200);
    expect(meRes.headers['cache-control']).toBe('no-store');
    expect(meRes.headers['set-cookie']).toBeTruthy();
    const body = meRes.json() as {
      data: { profile: { handle: string; displayName: string }; backupToken: string };
    };
    expect(body.data.profile.handle).toBeTruthy();
    // 默认昵称与内部 handle 必须相互独立，避免在 UI 间接暴露内部用户 ID
    expect(body.data.profile.displayName).not.toContain(body.data.profile.handle);

    const signedCookie = `ac_social_handle=${encodeURIComponent(body.data.backupToken)}`;

    // 未签名 6 位明文 Cookie 必须被拒绝（不得复用他人的 handle，而是签发新身份）
    const spoofedRes = await app.inject({
      method: 'GET',
      url: '/api/v1/social/me',
      remoteAddress: '127.0.0.2',
      headers: { cookie: `ac_social_handle=${body.data.profile.handle}` },
    });
    expect(spoofedRes.statusCode).toBe(200);
    expect(
      (spoofedRes.json() as { data: { profile: { handle: string } } }).data.profile.handle,
    ).not.toBe(body.data.profile.handle);

    // 转存相册接口天然幂等：重复 POST 同一 slug 不产生重复记录，超 1000 字符描述安全截断保存
    const firstSave = await app.inject({
      method: 'POST',
      url: '/api/v1/social/albums',
      headers: {
        cookie: signedCookie,
        origin: 'http://localhost:5173',
      },
      payload: {
        slug: 'demo-album',
        title: 'Demo Album',
        description: 'x'.repeat(1500),
      },
    });
    expect(firstSave.statusCode).toBe(200);
    expect(
      (firstSave.json() as { data: { album: { description: string } } }).data.album.description,
    ).toHaveLength(1000);
    const secondSave = await app.inject({
      method: 'POST',
      url: '/api/v1/social/albums',
      headers: {
        cookie: signedCookie,
        origin: 'http://localhost:5173',
      },
      payload: { slug: 'demo-album', title: 'Demo Album Updated' },
    });
    expect(secondSave.statusCode).toBe(200);
    expect((secondSave.json() as { data: { albums: unknown[] } }).data.albums).toHaveLength(1);

    const shareRes = await app.inject({
      method: 'POST',
      url: '/api/v1/social/shares',
      headers: {
        cookie: signedCookie,
        origin: 'http://localhost:5173',
      },
      payload: {
        toHandle: 'aB3k9Z',
        productSlug: 'demo',
        productName: 'Demo',
      },
    });
    expect(shareRes.statusCode).toBe(404);

    // 导出接口在无 Cookie 时同样签发持久化的 ac_social_handle Cookie
    const exportRes = await app.inject({
      method: 'GET',
      url: '/api/v1/social/me/export',
      remoteAddress: '127.0.0.3',
    });
    expect(exportRes.statusCode).toBe(200);
    expect(exportRes.headers['set-cookie']).toBeTruthy();

    await app.close();
  });

  it('returns live album copy on GET /api/v1/social/albums and falls back to snapshot when deleted', async () => {
    const albumId = '00000000-0000-4000-8000-000000000010';

    const database = {
      select: vi.fn().mockImplementation((fields?: Record<string, unknown>) => {
        let selectedTable: unknown;
        let albumItemJoinTable: unknown;
        const chain: Record<string, unknown> = {
          from: (table: unknown) => {
            selectedTable = table;
            return chain;
          },
          innerJoin: (table: unknown) => {
            albumItemJoinTable = table;
            return chain;
          },
          leftJoin: () => chain,
          where: () => chain,
          groupBy: () => {
            if (selectedTable === albumItems) {
              const isProductCount =
                albumItemJoinTable &&
                typeof fields === 'object' &&
                fields !== null &&
                'albumId' in fields;
              return Promise.resolve(
                isProductCount
                  ? [{ albumId, count: 3 }]
                  : [],
              );
            }
            return Promise.resolve([]);
          },
          orderBy: () => chain,
          limit: () => {
            if (selectedTable === socialProfiles) {
              return Promise.resolve([
                {
                  handle: 'aB3k9Z',
                  displayName: 'Visitor A',
                  socialLinks: [],
                  createdAt: new Date('2026-12-16T00:00:00Z'),
                },
              ]);
            }
            if (selectedTable === socialSavedAlbums) {
              return Promise.resolve([
                {
                  slug: 'spring-live',
                  snapshotTitle: '旧快照标题',
                  snapshotDescription: '旧快照描述',
                  coverUrl: null,
                  savedAt: new Date('2026-12-16T01:00:00Z'),
                  liveAlbumId: albumId,
                  liveTitle: '春季上新相册',
                  liveDescription: '现场实拍系列',
                },
                {
                  slug: 'deleted-album',
                  snapshotTitle: '已删除相册快照',
                  snapshotDescription: '保留历史标题描述',
                  coverUrl: null,
                  savedAt: new Date('2026-12-15T01:00:00Z'),
                  liveAlbumId: null,
                  liveTitle: null,
                  liveDescription: null,
                },
              ]);
            }
            return Promise.resolve([]);
          },
        };
        return chain;
      }),
    } as unknown as Database;

    const app = buildApp();
    const albumsSecret = 'secret-social-albums';
    registerSocialRoutes(app, 'http://localhost:5173', false, database, albumsSecret);

    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/social/albums',
      headers: {
        cookie: `ac_social_handle=${encodeURIComponent(signSocialBackupToken('aB3k9Z', albumsSecret))}`,
      },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      data: {
        albums: Array<{
          albumId?: string | null;
          slug: string;
          title: string;
          description: string;
          privateShare?: boolean;
          productCount?: number;
          mediaCount?: number;
        }>;
      };
    };
    expect(body.data.albums[0]).toMatchObject({
      albumId,
      slug: 'spring-live',
      title: '春季上新相册',
      description: '现场实拍系列',
      privateShare: false,
      productCount: 3,
      mediaCount: 3,
    });
    expect(body.data.albums[1]).toMatchObject({
      albumId: null,
      slug: 'deleted-album',
      title: '已删除相册快照',
      description: '保留历史标题描述',
      privateShare: false,
      productCount: 0,
      mediaCount: 0,
    });
    await app.close();
  });

  it('signs x-ac-social-handle-backup with HMAC-SHA256 to block 6-char handle enumeration', async () => {
    const secret = 'test-social-hmac-secret-0123456789';
    const app = buildApp();
    registerSocialRoutes(app, 'http://localhost:5173', false, undefined, secret);

    const createRes = await app.inject({
      method: 'GET',
      url: '/api/v1/social/me',
      remoteAddress: '127.0.0.4',
    });
    expect(createRes.statusCode).toBe(200);
    const created = createRes.json() as {
      data: {
        profile: { handle: string };
        backupToken: string;
      };
    };
    const { handle } = created.data.profile;
    expect(created.data.backupToken).toBe(signSocialBackupToken(handle, secret));
    expect(verifySocialBackupToken(created.data.backupToken, secret)).toBe(handle);
    expect(verifySocialBackupToken(handle, secret)).toBeUndefined();
    expect(
      verifySocialBackupToken(`${handle}.${'0'.repeat(64)}`, secret),
    ).toBeUndefined();

    // 传入未签名 6 位明文 handle 或篡改 HMAC 的请求头，必须被拒绝恢复（创建全新隔离档案，不可枚举原档案）
    const plainAttempt = await app.inject({
      method: 'GET',
      url: '/api/v1/social/me',
      remoteAddress: '127.0.0.5',
      headers: {
        'x-ac-social-handle-backup': handle,
      },
    });
    expect(plainAttempt.statusCode).toBe(200);
    const plainBody = plainAttempt.json() as {
      data: { profile: { handle: string } };
    };
    expect(plainBody.data.profile.handle).not.toBe(handle);

    const tamperedAttempt = await app.inject({
      method: 'GET',
      url: '/api/v1/social/me',
      remoteAddress: '127.0.0.6',
      headers: {
        'x-ac-social-handle-backup': `${handle}.${'a'.repeat(64)}`,
      },
    });
    expect(tamperedAttempt.statusCode).toBe(200);
    expect(
      (tamperedAttempt.json() as { data: { profile: { handle: string } } }).data
        .profile.handle,
    ).not.toBe(handle);

    // 传入合法签名 backupToken（无 Cookie）可准确恢复原档案
    const validRecover = await app.inject({
      method: 'GET',
      url: '/api/v1/social/me',
      headers: {
        'x-ac-social-handle-backup': created.data.backupToken,
      },
    });
    expect(validRecover.statusCode).toBe(200);
    expect(
      (validRecover.json() as { data: { profile: { handle: string } } }).data
        .profile.handle,
    ).toBe(handle);

    await app.close();
  });

  it('cascades DELETE /api/v1/social/me to current visitor pushSubscriptions without merging leads/orders', async () => {
    const deletedTables: unknown[] = [];
    const updatedTables: unknown[] = [];

    const database = {
      select: vi.fn().mockImplementation(() => {
        let selectedTable: unknown;
        const chain: Record<string, unknown> = {
          from: (table: unknown) => {
            selectedTable = table;
            return chain;
          },
          where: () => chain,
          limit: () => {
            if (selectedTable === visitors) {
              return Promise.resolve([
                { id: '00000000-0000-4000-8000-000000000099' },
              ]);
            }
            return Promise.resolve([]);
          },
        };
        return chain;
      }),
      delete: vi.fn().mockImplementation((table: unknown) => {
        deletedTables.push(table);
        const whereResult = {
          returning: () =>
            Promise.resolve(
              table === pushSubscriptions
                ? [{ id: '00000000-0000-4000-8000-000000000123' }]
                : [],
            ),
        };
        return {
          where: () => whereResult,
        };
      }),
      update: vi.fn().mockImplementation((table: unknown) => {
        updatedTables.push(table);
        return {
          set: () => ({
            where: () => Promise.resolve([]),
          }),
        };
      }),
      transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn(database),
      ),
    } as unknown as Database;

    const app = buildApp();
    registerSocialRoutes(
      app,
      'http://localhost:5173',
      false,
      database,
      'secret-delete-cascade',
    );

    const delRes = await app.inject({
      method: 'DELETE',
      url: '/api/v1/social/me',
      headers: {
        origin: 'http://localhost:5173',
        cookie: `ac_social_handle=${encodeURIComponent(signSocialBackupToken('aB3k9Z', 'secret-delete-cascade'))}; album_visitor=visitor-cookie-1`,
      },
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.json()).toEqual({
      data: {
        deleted: true,
        pushSubscriptionsCleared: 1,
      },
    });
    expect(database.transaction).toHaveBeenCalledTimes(1);
    expect(deletedTables).toEqual([socialProfiles, pushSubscriptions]);
    expect(updatedTables).toEqual([visitors]);

    const setCookies = delRes.headers['set-cookie'];
    expect(Array.isArray(setCookies)).toBe(true);
    expect((setCookies as string[]).some((c) => c.startsWith('ac_social_handle=;'))).toBe(true);
    expect((setCookies as string[]).some((c) => c.startsWith('album_visitor=;'))).toBe(true);

    await app.close();
  });
});
