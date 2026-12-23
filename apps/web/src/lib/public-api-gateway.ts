// 用户端统一 API 网关：仅暴露公开商城与访客社交能力，并按端点语义做短期缓存与写后失效
import { apiPaths, withApiQuery } from '@album-commerce/contracts';

import { i18n } from '../i18n/index.js';
import {
  ApiClientError,
  createIdempotencyKey,
  normalizeApiUrl,
  requestJson,
} from './api-client.js';
import { createGatewayBase, createGatewayCache } from './gateway-cache.js';

export interface PublicPushState {
  available: boolean;
  subscribed: boolean;
  pushRegistered?: boolean;
  effective?: boolean;
  publicKey: string | null;
}

const SETTINGS_TTL_MS = 60_000;
const CATEGORIES_TTL_MS = 30_000;
const PUSH_TTL_MS = 30_000;
const ALBUMS_TTL_MS = 10_000;
const SOCIAL_ME_TTL_MS = 10_000;
const SAVED_ALBUMS_TTL_MS = 5_000;
const FAVORITE_PRODUCTS_TTL_MS = 5_000;

const publicCache = createGatewayCache();

if (typeof window !== 'undefined') {
  window.addEventListener('album-commerce:store-settings-changed', () => {
    publicCache.invalidate(apiPaths.public.settings);
  });
  window.addEventListener('album-commerce:organization-changed', () => {
    publicCache.invalidate();
  });
  // 切换展示语言后失效公开读缓存，确保列表/分类/已收藏相册立即向后端拉取新语种译文
  i18n.on('languageChanged', () => {
    publicCache.invalidate();
  });
}

export { ApiClientError, createIdempotencyKey, normalizeApiUrl, withApiQuery };

export const publicApiPaths = {
  public: apiPaths.public,
  social: apiPaths.social,
} as const;

export const publicApiGateway = {
  paths: publicApiPaths,
  withQuery: withApiQuery,
  ...createGatewayBase(publicCache),

  getSettings<T>(init: RequestInit = {}): Promise<T> {
    return publicCache.cachedGet<T>(apiPaths.public.settings, SETTINGS_TTL_MS, init);
  },

  getAlbums<T>(init: RequestInit = {}): Promise<T> {
    return publicCache.cachedGet<T>(apiPaths.public.albums, ALBUMS_TTL_MS, init);
  },

  getCategories<T>(init: RequestInit = {}): Promise<T> {
    return publicCache.cachedGet<T>(apiPaths.public.categories, CATEGORIES_TTL_MS, init);
  },

  getPushSubscription(init: RequestInit = {}): Promise<PublicPushState> {
    return publicCache.cachedGet<PublicPushState>(
      apiPaths.public.pushSubscription,
      PUSH_TTL_MS,
      init,
    );
  },

  async setPushSubscription(payload: {
    enabled: boolean;
    locale?: 'zh-CN' | 'en-US';
    subscription?: PushSubscriptionJSON;
  }): Promise<PublicPushState> {
    const next = await requestJson<PublicPushState>(apiPaths.public.pushSubscription, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    // 直接用写接口返回值回填缓存，避免紧接一次冗余 GET
    return publicCache.set(apiPaths.public.pushSubscription, next, PUSH_TTL_MS);
  },

  getSocialMe<T>(
    init: RequestInit & { backupHandle?: string | null } = {},
  ): Promise<T> {
    const { backupHandle, headers, ...restInit } = init;
    const url = apiPaths.social.me;
    const mergedHeaders = new Headers(headers);
    if (backupHandle) {
      mergedHeaders.set('x-ac-social-handle-backup', backupHandle);
    }
    const requestInit: RequestInit = {
      ...restInit,
      ...(backupHandle || headers ? { headers: mergedHeaders } : {}),
    };
    return publicCache.cachedGet<T>(url, SOCIAL_ME_TTL_MS, requestInit);
  },

  async updateSocialMe<T>(body: unknown): Promise<T> {
    const res = await requestJson<T>(apiPaths.social.me, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
    publicCache.invalidate(apiPaths.social.me);
    return res;
  },

  exportSocialMe(): Promise<Record<string, unknown>> {
    return requestJson<Record<string, unknown>>(apiPaths.social.meExport);
  },

  async deleteSocialMe(): Promise<void> {
    await requestJson(apiPaths.social.me, { method: 'DELETE' });
    publicCache.invalidate();
  },

  getSavedAlbums<T>(init: RequestInit = {}): Promise<T> {
    return publicCache.cachedGet<T>(apiPaths.social.albums, SAVED_ALBUMS_TTL_MS, init);
  },

  getFavoriteProducts<T>(init: RequestInit = {}): Promise<T> {
    return publicCache.cachedGet<T>(
      apiPaths.public.favoriteProducts,
      FAVORITE_PRODUCTS_TTL_MS,
      init,
    );
  },

  invalidateFavoriteProducts(): void {
    publicCache.invalidate(apiPaths.public.favoriteProducts);
  },

  async saveAlbum<T>(payload: {
    slug: string;
    title?: string;
    description?: string | null;
    coverUrl?: string | null;
  }): Promise<T> {
    const res = await requestJson<T>(apiPaths.social.albums, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    publicCache.invalidate(apiPaths.social.albums);
    return res;
  },

  async unsaveAlbum<T>(slug: string): Promise<T> {
    const res = await requestJson<T>(apiPaths.social.album(slug), {
      method: 'DELETE',
    });
    publicCache.invalidate(apiPaths.social.albums);
    return res;
  },
} as const;
