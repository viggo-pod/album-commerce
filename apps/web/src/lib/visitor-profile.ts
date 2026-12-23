// 访客随机默认用户名生成（User.<6位base62>）、纯内存引导状态与多存储社交 Handle 备份恢复
const BASE62_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
export const VISITOR_ONBOARDING_KEY = 'ac_visitor_onboarding_v1';
export const VISITOR_ONBOARDING_SAVED_EVENT = 'album-commerce:visitor-onboarding-saved';
const SOCIAL_BACKUP_KEY = 'ac_social_handle_backup_v1';
const IDB_DB_NAME = 'ac_visitor_identity_db';
const IDB_STORE_NAME = 'identity';
const CACHE_NAME = 'ac-visitor-identity-v1';
const CACHE_URL = '/__visitor_handle_backup__';

export interface VisitorOnboardingProfile {
  displayName: string;
  contact?: string;
  completedAt: string;
}

// 访客引导资料使用 localStorage + 页面会话内存同步保存，实现跨刷新保留昵称与联系方式
let inMemoryVisitorOnboardingProfile: VisitorOnboardingProfile | null = null;

/**
 * 生成形如 User.<xxxxxx> 的 6 位 base62 随机用户名。
 */
export function generateDefaultVisitorName(): string {
  const bytes = new Uint8Array(6);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 6; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let suffix = '';
  for (let i = 0; i < 6; i += 1) {
    suffix += BASE62_ALPHABET[bytes[i]! % BASE62_ALPHABET.length];
  }
  return `User.${suffix}`;
}

export function readVisitorOnboardingProfile(): VisitorOnboardingProfile | null {
  if (inMemoryVisitorOnboardingProfile) return inMemoryVisitorOnboardingProfile;
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(VISITOR_ONBOARDING_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<VisitorOnboardingProfile>;
    if (!parsed || typeof parsed.displayName !== 'string' || !parsed.displayName.trim()) {
      return null;
    }
    const record: VisitorOnboardingProfile = {
      displayName: parsed.displayName.trim(),
      ...(typeof parsed.contact === 'string' && parsed.contact.trim()
        ? { contact: parsed.contact.trim() }
        : {}),
      completedAt:
        typeof parsed.completedAt === 'string'
          ? parsed.completedAt
          : new Date().toISOString(),
    };
    inMemoryVisitorOnboardingProfile = record;
    return record;
  } catch {
    return null;
  }
}

export function saveVisitorOnboardingProfile(
  displayName: string,
  contact?: string,
): VisitorOnboardingProfile {
  const normalizedName = displayName.trim() || generateDefaultVisitorName();
  const normalizedContact = contact?.trim() || undefined;
  const record: VisitorOnboardingProfile = {
    displayName: normalizedName,
    ...(normalizedContact ? { contact: normalizedContact } : {}),
    completedAt: new Date().toISOString(),
  };
  inMemoryVisitorOnboardingProfile = record;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(VISITOR_ONBOARDING_KEY, JSON.stringify(record));
    } catch {
      // 无痕模式或存储受限时忽略持久化异常
    }
    window.dispatchEvent(
      new CustomEvent<VisitorOnboardingProfile>(VISITOR_ONBOARDING_SAVED_EVENT, {
        detail: record,
      }),
    );
  }
  return record;
}

export function clearVisitorOnboardingProfile(): void {
  inMemoryVisitorOnboardingProfile = null;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(VISITOR_ONBOARDING_KEY);
    } catch {
      // 忽略异常
    }
  }
}

function openIdentityDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = window.indexedDB.open(IDB_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE_NAME)) {
        db.createObjectStore(IDB_STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IDB open failed'));
  });
}

// 社交身份 handle 多存储备份（localStorage + IndexedDB + CacheStorage）
export async function backupSocialHandle(handle: string): Promise<void> {
  if (typeof window === 'undefined' || !handle) return;
  try {
    window.localStorage.setItem(SOCIAL_BACKUP_KEY, handle);
  } catch {
    // 忽略无痕模式或存储受限
  }
  if ('indexedDB' in window) {
    try {
      const db = await openIdentityDb();
      await new Promise<void>((resolve) => {
        const tx = db.transaction(IDB_STORE_NAME, 'readwrite');
        tx.objectStore(IDB_STORE_NAME).put(handle, SOCIAL_BACKUP_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
      db.close();
    } catch {
      // 忽略 IDB 异常
    }
  }
  if ('caches' in window) {
    try {
      const cache = await window.caches.open(CACHE_NAME);
      await cache.put(CACHE_URL, new Response(handle));
    } catch {
      // 忽略 CacheStorage 异常
    }
  }
}

export async function recoverSocialHandleBackup(): Promise<string | null> {
  if (typeof window === 'undefined') return null;
  try {
    const ls = window.localStorage.getItem(SOCIAL_BACKUP_KEY)?.trim();
    if (ls) return ls;
  } catch {
    // 忽略
  }
  if ('indexedDB' in window) {
    try {
      const db = await openIdentityDb();
      const val = await new Promise<string | null>((resolve) => {
        const tx = db.transaction(IDB_STORE_NAME, 'readonly');
        const req = tx.objectStore(IDB_STORE_NAME).get(SOCIAL_BACKUP_KEY);
        req.onsuccess = () =>
          resolve(typeof req.result === 'string' ? req.result : null);
        req.onerror = () => resolve(null);
      });
      db.close();
      if (val) return val;
    } catch {
      // 忽略
    }
  }
  if ('caches' in window) {
    try {
      const cache = await window.caches.open(CACHE_NAME);
      const res = await cache.match(CACHE_URL);
      const txt = res ? (await res.text()).trim() : '';
      if (txt) return txt;
    } catch {
      // 忽略
    }
  }
  return null;
}

export async function clearSocialHandleBackup(): Promise<void> {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(SOCIAL_BACKUP_KEY);
  } catch {
    // 忽略
  }
  if ('indexedDB' in window) {
    try {
      const db = await openIdentityDb();
      await new Promise<void>((resolve) => {
        const tx = db.transaction(IDB_STORE_NAME, 'readwrite');
        tx.objectStore(IDB_STORE_NAME).delete(SOCIAL_BACKUP_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
      db.close();
    } catch {
      // 忽略
    }
  }
  if ('caches' in window) {
    try {
      await window.caches.delete(CACHE_NAME);
    } catch {
      // 忽略
    }
  }
}
