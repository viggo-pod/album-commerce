import { describe, expect, it, vi } from 'vitest';

const { orgId, adminId } = vi.hoisted(() => ({
  orgId: '00000000-0000-4000-8000-000000000001',
  adminId: '00000000-0000-4000-8000-000000000002',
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
import type { Database } from '../infra/database.js';
import type { TaskQueue } from '../infra/task-queue.js';
import {
  featureFlagEnabled,
  posterCopyTranslateSchema,
  registerSettingsRoutes,
  sanitizeStoredSettingValue,
  settingsSchema,
} from './settings.js';

describe('store settings URL boundary', () => {
  it('accepts HTTP(S) URLs and rejects executable schemes', () => {
    expect(
      settingsSchema.safeParse({
        logoUrl: 'https://example.com/logo.svg',
        socialLinks: [
          { platform: 'Website', handleOrUrl: 'http://example.com/contact' },
        ],
      }).success,
    ).toBe(true);
    expect(
      settingsSchema.safeParse({ logoUrl: 'javascript:alert(1)' }).success,
    ).toBe(false);
    expect(
      settingsSchema.safeParse({
        socialLinks: [
          { platform: 'Website', handleOrUrl: 'data:text/html,test' },
        ],
      }).success,
    ).toBe(false);
  });

  it('rejects retired dead settings keys (analyticsRetentionDays, themePrimaryColor, themeAccentColor)', () => {
    expect(
      settingsSchema.safeParse({ analyticsRetentionDays: 90 }).success,
    ).toBe(false);
    expect(
      settingsSchema.safeParse({ themePrimaryColor: '#112233' }).success,
    ).toBe(false);
    expect(
      settingsSchema.safeParse({ themeAccentColor: '#445566' }).success,
    ).toBe(false);
  });

  it('accepts valid IANA time zones and rejects invalid names', () => {
    expect(
      settingsSchema.safeParse({ timeZone: 'Australia/Sydney' }).success,
    ).toBe(true);
    expect(settingsSchema.safeParse({ timeZone: 'Mars/Olympus' }).success).toBe(
      false,
    );
  });

  it('validates sharePosterTemplate whitelist values', () => {
    expect(
      settingsSchema.safeParse({ sharePosterTemplate: 'poster_dark_luxury' }).success,
    ).toBe(true);
    expect(
      settingsSchema.safeParse({ sharePosterTemplate: 'poster_invalid_one' }).success,
    ).toBe(false);
    expect(
      settingsSchema.safeParse({
        newArrivalConfig: {
          enabled: true,
          windowSeconds: 600,
          dailyCapPerVisitor: 3,
        },
      }).success,
    ).toBe(true);
    expect(
      settingsSchema.safeParse({
        newArrivalConfig: {
          enabled: true,
          windowSeconds: 89,
          dailyCapPerVisitor: 3,
        },
      }).success,
    ).toBe(false);
    expect(
      settingsSchema.safeParse({
        newArrivalConfig: {
          enabled: true,
          windowSeconds: 1801,
          dailyCapPerVisitor: 3,
        },
      }).success,
    ).toBe(false);
  });
});

describe('feature flag boundary', () => {
  it('defaults missing or invalid flags to enabled and honors explicit false', () => {
    expect(featureFlagEnabled(undefined, 'comments')).toBe(true);
    expect(featureFlagEnabled({ comments: false }, 'comments')).toBe(false);
    expect(featureFlagEnabled({ comments: 'false' }, 'comments')).toBe(true);
  });

  it('defaults stripePayment to disabled unless explicitly enabled', () => {
    expect(featureFlagEnabled(undefined, 'stripePayment')).toBe(false);
    expect(featureFlagEnabled({ stripePayment: false }, 'stripePayment')).toBe(
      false,
    );
    expect(featureFlagEnabled({ stripePayment: 'true' }, 'stripePayment')).toBe(
      false,
    );
    expect(featureFlagEnabled({ stripePayment: true }, 'stripePayment')).toBe(
      true,
    );
  });
});

describe('settings input & legacy normalization', () => {
  it('trims whitespace, clears empty nullable strings, and normalizes currency', () => {
    const parsed = settingsSchema.safeParse({
      storeName: '  North Coast Studio  ',
      logoUrl: '  https://example.com/logo.png  ',
      defaultCurrency: ' aud ',
      socialLinks: [{ platform: 'Email', handleOrUrl: '  support@example.com  ' }],
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data).toMatchObject({
        storeName: 'North Coast Studio',
        logoUrl: 'https://example.com/logo.png',
        defaultCurrency: 'AUD',
        socialLinks: [{ platform: 'Email', handleOrUrl: 'support@example.com' }],
      });
    }
    const clearedCurrency = settingsSchema.safeParse({ defaultCurrency: '' });
    expect(clearedCurrency.success).toBe(true);
    if (clearedCurrency.success) {
      expect(clearedCurrency.data.defaultCurrency).toBeNull();
    }
  });

  it('sanitizes dirty legacy database values and strips obsolete feature keys', () => {
    expect(sanitizeStoredSettingValue('privacyUrl', '')).toBeUndefined();
    expect(
      sanitizeStoredSettingValue('logoUrl', 'http://127.0.0.1/old.png'),
    ).toBeUndefined();
    expect(
      sanitizeStoredSettingValue('featureFlags', {
        comments: false,
        stripePayment: true,
        legacyLive: true,
      }),
    ).toEqual({ comments: false, stripePayment: true });
    expect(
      sanitizeStoredSettingValue('featureFlags', {
        stripePayment: false,
      }),
    ).toEqual({ stripePayment: false });
    // 纯数字字符串历史被 jsonb 解析为数字时仍应恢复为字符串
    expect(sanitizeStoredSettingValue('sharePosterSubtitle', 12345)).toBe('12345');
    expect(sanitizeStoredSettingValue('sharePosterFooterText', 998877)).toBe('998877');
    expect(
      sanitizeStoredSettingValue('sharePosterSubtitle', {
        'zh-CN': '精品好物',
        'en-US': 'Curated picks',
      }),
    ).toEqual({
      'zh-CN': '精品好物',
      'en-US': 'Curated picks',
    });
    expect(
      sanitizeStoredSettingValue('sharePosterSubtitle', {
        'zh-CN': '   ',
        'en-US': '',
      }),
    ).toBeUndefined();
    expect(
      sanitizeStoredSettingValue('analyticsRetentionDays', 90),
    ).toBeUndefined();
  });
});

describe('poster copy explicit translate & manual save', () => {
  it('validates posterCopyTranslateSchema and rejects identical locales', () => {
    expect(
      posterCopyTranslateSchema.safeParse({
        sourceLocale: 'zh-CN',
        targetLocale: 'en-US',
        subtitle: '向你推荐好物',
      }).success,
    ).toBe(true);
    expect(
      posterCopyTranslateSchema.safeParse({
        sourceLocale: 'zh-CN',
        targetLocale: 'zh-CN',
        subtitle: '测试',
      }).success,
    ).toBe(false);
  });

  it('translates poster copy via POST /api/v1/admin/settings/poster-copy/translate without writing DB', async () => {
    const app = await buildApp({ logger: false });
    const translateBatch = vi.fn().mockResolvedValue(['Winter picks', 'Scan QR code']);
    const database = {
      transaction: vi.fn(),
    } as unknown as Database;

    registerSettingsRoutes(app, database, 'http://localhost:3000', {
      translationAdapter: {
        translate: vi.fn(),
        translateBatch,
      },
    });

    const okRes = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/settings/poster-copy/translate',
      payload: {
        sourceLocale: 'zh-CN',
        targetLocale: 'en-US',
        subtitle: '冬季好物',
        footerText: '扫码看款',
      },
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json()).toEqual({
      data: {
        targetLocale: 'en-US',
        subtitle: 'Winter picks',
        footerText: 'Scan QR code',
      },
    });
    expect(translateBatch).toHaveBeenCalledTimes(1);
    expect(translateBatch).toHaveBeenCalledWith({
      texts: ['冬季好物', '扫码看款'],
      sourceLocale: 'zh-CN',
      targetLocale: 'en-US',
      timeoutMs: 30_000,
    });
    expect(database.transaction).not.toHaveBeenCalled();

    const emptyRes = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/settings/poster-copy/translate',
      payload: {
        sourceLocale: 'zh-CN',
        targetLocale: 'en-US',
        subtitle: '   ',
        footerText: null,
      },
    });
    expect(emptyRes.statusCode).toBe(400);

    await app.close();
  });

  it('returns 503 when translation adapter is unconfigured and 502 when adapter throws', async () => {
    const unconfiguredApp = await buildApp({ logger: false });
    registerSettingsRoutes(unconfiguredApp, {} as Database, 'http://localhost:3000');
    const res503 = await unconfiguredApp.inject({
      method: 'POST',
      url: '/api/v1/admin/settings/poster-copy/translate',
      payload: {
        sourceLocale: 'zh-CN',
        targetLocale: 'en-US',
        subtitle: '新品',
      },
    });
    expect(res503.statusCode).toBe(503);
    await unconfiguredApp.close();

    const failingApp = await buildApp({ logger: false });
    registerSettingsRoutes(failingApp, {} as Database, 'http://localhost:3000', {
      translationAdapter: {
        translate: vi.fn().mockRejectedValue(new Error('upstream timeout')),
        translateBatch: vi.fn().mockRejectedValue(new Error('upstream timeout')),
      },
    });
    const res502 = await failingApp.inject({
      method: 'POST',
      url: '/api/v1/admin/settings/poster-copy/translate',
      payload: {
        sourceLocale: 'zh-CN',
        targetLocale: 'en-US',
        subtitle: '新品',
      },
    });
    expect(res502.statusCode).toBe(502);
    await failingApp.close();
  });

  it('saves exact manual poster copy on PUT /api/v1/admin/settings without auto-translating empty sibling locale', async () => {
    const app = await buildApp({ logger: false });
    const translate = vi.fn();
    const translateBatch = vi.fn();
    const enqueue = vi.fn();
    const insertedValues: Array<Record<string, unknown>> = [];
    const database = {
      transaction: vi.fn(async (cb: (tx: unknown) => Promise<void>) => {
        const tx = {
          insert: () => ({
            values: (val: Record<string, unknown>) => {
              insertedValues.push(val);
              return { onConflictDoUpdate: async () => undefined };
            },
          }),
          delete: () => ({
            where: async () => undefined,
          }),
        };
        await cb(tx);
      }),
    } as unknown as Database;

    registerSettingsRoutes(app, database, 'http://localhost:3000', {
      translationAdapter: { translate, translateBatch },
      taskQueue: { enqueue } as unknown as TaskQueue,
    });

    const saveRes = await app.inject({
      method: 'PUT',
      url: '/api/v1/admin/settings',
      payload: {
        sharePosterSubtitle: { 'zh-CN': '仅中文自定义' },
        sharePosterFooterText: null,
      },
    });
    expect(saveRes.statusCode).toBe(200);
    expect(saveRes.json()).toEqual({
      data: {
        sharePosterSubtitle: { 'zh-CN': '仅中文自定义' },
        sharePosterFooterText: null,
      },
    });
    expect(translate).not.toHaveBeenCalled();
    expect(translateBatch).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();

    await app.close();
  });
});
