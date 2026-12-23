// 商家端统一 API 网关：仅暴露后台管理能力，并按端点语义做短期缓存与写后失效
import { apiPaths, withApiQuery } from '@album-commerce/contracts';

import {
  API_UNAUTHORIZED_EVENT,
  ApiClientError,
  computeFileSha256Hex,
  createIdempotencyKey,
  normalizeApiUrl,
  requestJson,
  uploadMediaFile,
  uploadVideoMediaFile,
  type MediaUploadResult,
  type UploadProgress,
} from './api-client.js';
import { createGatewayBase, createGatewayCache } from './gateway-cache.js';

const ME_TTL_MS = 30_000;
const SETTINGS_TTL_MS = 30_000;
const TAXONOMY_TTL_MS = 15_000;
const MEDIA_TTL_MS = 5_000;

const adminCache = createGatewayCache();

if (typeof window !== 'undefined') {
  window.addEventListener(API_UNAUTHORIZED_EVENT, () => {
    adminCache.invalidate();
  });
  window.addEventListener('album-commerce:store-settings-changed', () => {
    adminCache.invalidate(apiPaths.admin.settings);
  });
  window.addEventListener('album-commerce:organization-changed', () => {
    adminCache.invalidate();
  });
}

export interface EffectiveUploadLimits {
  maxImageBytes: number;
  maxVideoBytes: number;
  maxUploadBytes: number;
}

interface StorageUsageLimitsPayload {
  entitlement?: {
    singleFileMaxBytes?: number;
    maxVideoBytes?: number;
  };
  uploadLimits?: EffectiveUploadLimits;
}

/** 格式化字节上限为可读字符串，供所有文件上传校验提示复用。 */
export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let unitIndex = 0;
  let value = bytes;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value >= 10 || unitIndex === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[unitIndex]}`;
}

/** 按文件 MIME 返回当前站点配置生效的单文件大小上限。 */
export function resolveUploadLimitForFile(
  file: Pick<File, 'type'>,
  limits: EffectiveUploadLimits,
): number {
  return file.type.toLowerCase() === 'video/mp4'
    ? limits.maxVideoBytes
    : limits.maxImageBytes;
}

export interface MediaPreflightItemInput {
  sha256: string;
  byteSize: number;
  originalName: string;
  mimeType?: string;
}

export interface MediaPreflightItemResult {
  sha256: string;
  status: 'instant' | 'processing' | 'upload_required' | 'rejected';
  reason?: 'UNSUPPORTED_TYPE' | 'FILE_TOO_LARGE';
  limit?: number;
  media?: MediaUploadResult;
}

export {
  API_UNAUTHORIZED_EVENT,
  ApiClientError,
  computeFileSha256Hex,
  createIdempotencyKey,
  normalizeApiUrl,
  withApiQuery,
  type MediaUploadResult,
  type UploadProgress,
};

export const adminApiPaths = apiPaths.admin;

export const adminApiGateway = {
  paths: adminApiPaths,
  withQuery: withApiQuery,
  ...createGatewayBase(adminCache),

  async uploadMediaFile(
    file: File,
    onProgress: (progress: UploadProgress) => void,
  ): Promise<MediaUploadResult[]> {
    const result = await uploadMediaFile(file, onProgress);
    adminCache.invalidate(apiPaths.admin.media);
    return result;
  },

  async uploadVideoMediaFile(
    file: File,
    onProgress: (progress: UploadProgress) => void,
    waitIfPaused: () => Promise<void>,
    expectedSha256?: string,
  ): Promise<MediaUploadResult> {
    const result = await uploadVideoMediaFile(
      file,
      onProgress,
      waitIfPaused,
      expectedSha256,
    );
    adminCache.invalidate(apiPaths.admin.media);
    return result;
  },

  /** 分批预检待上传文件的大小上限与 SHA-256 秒传命中情况（每批最多 200 条）。 */
  async preflightMediaUploads(
    items: MediaPreflightItemInput[],
  ): Promise<MediaPreflightItemResult[]> {
    const allResults: MediaPreflightItemResult[] = [];
    for (let offset = 0; offset < items.length; offset += 200) {
      const batch = items.slice(offset, offset + 200);
      const response = await requestJson<{ results: MediaPreflightItemResult[] }>(
        apiPaths.admin.mediaPreflight,
        {
          method: 'POST',
          body: JSON.stringify({ items: batch }),
        },
      );
      allResults.push(...(response.results ?? []));
    }
    return allResults;
  },

  getMe<T>(init: RequestInit = {}): Promise<T> {
    return adminCache.cachedGet<T>(apiPaths.admin.me, ME_TTL_MS, init);
  },

  async login<T>(body: unknown): Promise<T> {
    const res = await requestJson<T>(apiPaths.admin.login, {
      method: 'POST',
      body: JSON.stringify(body),
    });
    adminCache.invalidate();
    return res;
  },

  async refreshSession<T = { ok: boolean; sessionId: string }>(): Promise<T> {
    const res = await requestJson<T>(apiPaths.admin.refresh, {
      method: 'POST',
    });
    adminCache.invalidate(apiPaths.admin.me);
    return res;
  },

  getSettings<T>(init: RequestInit = {}): Promise<T> {
    return adminCache.cachedGet<T>(apiPaths.admin.settings, SETTINGS_TTL_MS, init);
  },

  async saveSettings<T>(body: unknown): Promise<T> {
    const saved = await requestJson<T>(apiPaths.admin.settings, {
      method: 'PUT',
      body: JSON.stringify(body),
    });
    // 部分字段 PUT 仅返回提交键值，必须失效全量设置缓存避免后续读取丢失未提交字段
    adminCache.invalidate(apiPaths.admin.settings);
    adminCache.invalidate(apiPaths.admin.storageUsage);
    return saved;
  },

  translatePosterCopy<
    T = {
      targetLocale: 'zh-CN' | 'en-US';
      subtitle: string | null;
      footerText: string | null;
    },
  >(
    body: {
      sourceLocale: 'zh-CN' | 'en-US';
      targetLocale: 'zh-CN' | 'en-US';
      subtitle: string | null;
      footerText: string | null;
    },
    init: RequestInit = {},
  ): Promise<T> {
    return requestJson<T>(apiPaths.admin.posterCopyTranslate, {
      ...init,
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  /** 拉取并归一化当前站点生效的文件上传大小限制，用于前置拦截超限请求。 */
  async getEffectiveUploadLimits(
    init: RequestInit = {},
  ): Promise<EffectiveUploadLimits | null> {
    const res = await adminCache.cachedGet<StorageUsageLimitsPayload>(
      apiPaths.admin.storageUsage,
      5_000,
      init,
    );
    const maxImageBytes =
      res.uploadLimits?.maxImageBytes ?? res.entitlement?.singleFileMaxBytes;
    const maxVideoBytes =
      res.uploadLimits?.maxVideoBytes ?? res.entitlement?.maxVideoBytes;
    if (!maxImageBytes || !maxVideoBytes) {
      return null;
    }
    return {
      maxImageBytes,
      maxVideoBytes,
      maxUploadBytes: res.uploadLimits?.maxUploadBytes ?? maxImageBytes,
    };
  },

  getCategories<T>(init: RequestInit = {}): Promise<T> {
    return adminCache.cachedGet<T>(apiPaths.admin.categories, TAXONOMY_TTL_MS, init);
  },

  getTags<T>(init: RequestInit = {}): Promise<T> {
    return adminCache.cachedGet<T>(apiPaths.admin.tags, TAXONOMY_TTL_MS, init);
  },

  getBrands<T>(init: RequestInit = {}): Promise<T> {
    return adminCache.cachedGet<T>(apiPaths.admin.brands, TAXONOMY_TTL_MS, init);
  },

  getAlbums<T>(init: RequestInit = {}): Promise<T> {
    return adminCache.cachedGet<T>(apiPaths.admin.albums, TAXONOMY_TTL_MS, init);
  },

  getMediaList<T>(query?: string | URLSearchParams, init: RequestInit = {}): Promise<T> {
    const queryString = typeof query === 'string' ? query : query?.toString();
    const url = queryString ? `${apiPaths.admin.media}?${queryString}` : apiPaths.admin.media;
    return adminCache.cachedGet<T>(url, MEDIA_TTL_MS, init);
  },

  getMediaFolders<T>(init: RequestInit = {}): Promise<T> {
    return adminCache.cachedGet<T>(apiPaths.admin.mediaFolders, TAXONOMY_TTL_MS, init);
  },

  getMediaTags<T>(init: RequestInit = {}): Promise<T> {
    return adminCache.cachedGet<T>(apiPaths.admin.mediaTags, TAXONOMY_TTL_MS, init);
  },
} as const;
