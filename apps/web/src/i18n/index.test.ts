import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import en from './en.js';
import { roleStorageKey } from '../lib/role-storage.js';
import {
  LOCALE_STORAGE_NAME,
  enumLabel,
  i18n,
  normalizeBrowserLocale,
  resolveEffectiveLocale,
} from './index.js';
import zhCN from './zh-CN.js';

describe('i18next modular configuration', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('translates parameterized catalog results across locales', async () => {
    await i18n.changeLanguage('zh-CN');
    expect(i18n.t('catalog.results', { count: 12, page: 2 })).toBe(
      '共找到 12 件商品 · 第 2 页',
    );
    await i18n.changeLanguage('en-US');
    expect(i18n.t('catalog.results', { count: 12, page: 2 })).toBe(
      '12 product(s) found · page 2',
    );
  });

  it('resolves enum labels with safe raw-code fallback', async () => {
    await i18n.changeLanguage('zh-CN');
    expect(enumLabel('availability', 'limited')).toBe('少量库存');
    expect(enumLabel('availability', 'unmapped_code')).toBe('unmapped_code');
    expect(enumLabel('availability', null)).toBe('—');
  });

  it('maps simplified/traditional Chinese to zh-CN and non-Chinese locales to en-US', () => {
    expect(normalizeBrowserLocale('zh-CN')).toBe('zh-CN');
    expect(normalizeBrowserLocale('zh-TW')).toBe('zh-CN');
    expect(normalizeBrowserLocale('zh-HK')).toBe('zh-CN');
    expect(normalizeBrowserLocale('zh-Hant')).toBe('zh-CN');
    expect(normalizeBrowserLocale('zh')).toBe('zh-CN');
    expect(normalizeBrowserLocale('en-US')).toBe('en-US');
    expect(normalizeBrowserLocale('en-GB')).toBe('en-US');
    expect(normalizeBrowserLocale('ja-JP')).toBe('en-US');
    expect(normalizeBrowserLocale('fr-FR')).toBe('en-US');
    expect(normalizeBrowserLocale('')).toBeNull();
  });

  it('prefers browser primary language over store default when empty-state storage is unset', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('window', {
      location: { search: '' },
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => store.set(key, value),
      },
    });

    vi.stubGlobal('navigator', {
      languages: ['zh-TW', 'en-US'],
      language: 'zh-TW',
    });
    expect(resolveEffectiveLocale('en-US')).toBe('zh-CN');

    vi.stubGlobal('navigator', {
      languages: ['ja-JP', 'zh-CN'],
      language: 'ja-JP',
    });
    expect(resolveEffectiveLocale('zh-CN')).toBe('en-US');

    store.set(roleStorageKey(LOCALE_STORAGE_NAME, 'user'), 'zh-CN');
    expect(resolveEffectiveLocale('en-US')).toBe('zh-CN');
  });

  it('applies ?lang= for the page session without persisting or leaking into the other role', () => {
    const store = new Map<string, string>();
    const stubWindow = (search: string, pathname = '/') =>
      vi.stubGlobal('window', {
        location: { search, pathname },
        localStorage: {
          getItem: (key: string) => store.get(key) ?? null,
          setItem: (key: string, value: string) => store.set(key, value),
        },
      });
    vi.stubGlobal('navigator', { languages: ['ja-JP'], language: 'ja-JP' });

    stubWindow('?lang=zh-CN');
    expect(resolveEffectiveLocale()).toBe('zh-CN');
    // 不写入任何本地存储键
    expect([...store.keys()]).toEqual([]);
    // 同一页面会话后续解析（URL 已无 lang）仍保持覆盖值
    stubWindow('');
    expect(resolveEffectiveLocale()).toBe('zh-CN');

    // 商家端已保存的语言偏好使用独立键，互不影响
    store.set(roleStorageKey(LOCALE_STORAGE_NAME, 'admin'), 'en-US');
    expect(store.get(roleStorageKey(LOCALE_STORAGE_NAME, 'user'))).toBeUndefined();
  });

  it('maintains 100% key parity across zh-CN and en-US resource bundles', () => {
    const zhKeys = Object.keys(zhCN).sort();
    const enKeys = Object.keys(en).sort();
    expect(zhKeys).toEqual(enKeys);
  });

  it('keeps placeholder parameters identical and single-braced across locales', () => {
    const extractParams = (text: string) =>
      [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const key of Object.keys(zhCN) as Array<keyof typeof zhCN>) {
      const zhText = String(zhCN[key]);
      const enText = String(en[key]);
      expect(zhText).not.toContain('{{');
      expect(enText).not.toContain('{{');
      expect(extractParams(zhText)).toEqual(extractParams(enText));
    }
  });

  it('resolves newly externalized platform labels and poster initial fallbacks', async () => {
    await i18n.changeLanguage('zh-CN');
    expect(i18n.t('social.platform.WeChat')).toBe('微信');
    expect(i18n.t('admin.shareDialog.posterLabel.fallbackInitial')).toBe('店');
    expect(i18n.t('social.deleteConfirmKeyword')).toBe('确认删除');
    expect(i18n.t('social.deleteConfirmWarning')).toContain('立即删除');

    await i18n.changeLanguage('en-US');
    expect(i18n.t('social.platform.WeChat')).toBe('WeChat');
    expect(i18n.t('admin.shareDialog.posterLabel.fallbackInitial')).toBe('S');
    expect(i18n.t('social.deleteConfirmKeyword')).toBe('DELETE');
    expect(i18n.t('social.deleteConfirmWarning')).toContain('immediately');
  });

  it('contains zero unused orphan i18n keys outside documented dynamic prefixes', () => {
    const collectSourceFiles = (dir: string, skipSubdirs: string[] = []): string[] => {
      const files: string[] = [];
      for (const entry of readdirSync(dir)) {
        if (entry === 'node_modules' || entry === 'dist') continue;
        const full = join(dir, entry);
        if (skipSubdirs.some((skip) => full === skip)) continue;
        const st = statSync(full);
        if (st.isDirectory()) {
          files.push(...collectSourceFiles(full, skipSubdirs));
        } else if (full.endsWith('.ts') || full.endsWith('.tsx')) {
          files.push(full);
        }
      }
      return files;
    };

    const webRoot = resolve(__dirname, '../..');
    const contractsRoot = resolve(__dirname, '../../../../packages/contracts/src');
    const dictDirs = [resolve(__dirname, 'zh-CN'), resolve(__dirname, 'en')];
    const sources = [
      ...collectSourceFiles(webRoot, dictDirs),
      ...collectSourceFiles(contractsRoot),
    ]
      .filter((filePath) => !filePath.endsWith('i18n/index.test.ts'))
      .map((filePath) => readFileSync(filePath, 'utf8'))
      .join('\n');

    const dynamicPrefixes = [
      'enum.',
      'social.platform.',
      'settings.qrTemplate.',
      'settings.qrTemplateTag.',
      'settings.posterTemplate.',
      'settings.theme.',
      'admin.arrivals.status.',
      'admin.orders.status.',
      'admin.orders.payStatus.',
      'common.availability.',
    ];

    const orphans = Object.keys(zhCN).filter(
      (key) =>
        !dynamicPrefixes.some((prefix) => key.startsWith(prefix)) &&
        !sources.includes(key),
    );
    expect(orphans).toEqual([]);
  });
});
