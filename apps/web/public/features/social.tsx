import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  appPaths,
  type ProductAvailability,
  type SocialLinkItem,
} from '@album-commerce/contracts';

import {
  Cookie,
  Download,
  Package,
  Star,
  Trash2,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge.js';
import { Button } from '@/components/ui/button.js';
import { useConfirm } from '@/components/ui/confirm-dialog.js';
import { Input } from '@/components/ui/input.js';
import { Skeleton } from '@/components/ui/skeleton.js';
import { showToast } from '@/components/ui/toast.js';
import { COOKIE_PREF_KEY } from '@/components/cookie-consent-banner.js';
import { clearRoleStorage } from '@/lib/role-storage.js';
import { formatMoney } from '@/lib/locale-format.js';
import { PersonalizationSettingsPanel } from '@/components/personalization-settings-panel.js';
import { SocialLinksEditor } from '@/components/social-links-editor.js';
import { PaginationBar, useListPagination } from '@/components/pagination-bar.js';
import {
  AlbumMetaBadges,
  invalidateInteractionStateCache,
  MediaPreview,
  type MediaView,
} from '../pages/shared.js';
import {
  backupSocialHandle,
  clearSocialHandleBackup,
  clearVisitorOnboardingProfile,
  readVisitorOnboardingProfile,
  recoverSocialHandleBackup,
  saveVisitorOnboardingProfile,
  VISITOR_ONBOARDING_SAVED_EVENT,
  type VisitorOnboardingProfile,
} from '@/lib/visitor-profile.js';
import { useFeatureFlags, useI18n } from '@/design-system.js';
import { i18n } from '@/i18n/index.js';
import { publicApiGateway } from '@/lib/public-api-gateway.js';
import styles from './social.module.css';

interface SocialProfile {
  handle: string;
  displayName: string;
  socialLinks: SocialLinkItem[];
}

export function UserSettingsPage() {
  const { t } = useI18n();
  const confirm = useConfirm();
  const [profile, setProfile] = useState<SocialProfile | null>(null);
  const [draftDisplayName, setDraftDisplayName] = useState('');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [profileLoading, setProfileLoading] = useState(true);
  const [deletingIdentity, setDeletingIdentity] = useState(false);

  useEffect(() => {
    const onOnboardingSaved = (event: Event) => {
      const detail = (event as CustomEvent<VisitorOnboardingProfile>).detail;
      if (!detail?.displayName) return;
      setDraftDisplayName(detail.displayName);
      setProfile((prev) =>
        prev ? { ...prev, displayName: detail.displayName } : prev,
      );
    };
    window.addEventListener(VISITOR_ONBOARDING_SAVED_EVENT, onOnboardingSaved);
    return () => {
      window.removeEventListener(VISITOR_ONBOARDING_SAVED_EVENT, onOnboardingSaved);
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setProfileLoading(true);
    void recoverSocialHandleBackup()
      .then((backupHandle) =>
        publicApiGateway.getSocialMe<{
          profile: SocialProfile;
          backupToken?: string;
        }>({
          signal: controller.signal,
          backupHandle,
        }),
      )
      .then((res) => {
        if (controller.signal.aborted) return;
        const localOnboarding = readVisitorOnboardingProfile();
        const syncedProfile =
          localOnboarding && localOnboarding.displayName !== res.profile.displayName
            ? { ...res.profile, displayName: localOnboarding.displayName }
            : res.profile;
        if (localOnboarding && localOnboarding.displayName !== res.profile.displayName) {
          void publicApiGateway
            .updateSocialMe({ displayName: localOnboarding.displayName })
            .catch(() => undefined);
        }
        setProfile(syncedProfile);
        setDraftDisplayName(syncedProfile.displayName);
        setLoadError(null);
        if (res.backupToken) {
          void backupSocialHandle(res.backupToken);
        }
      })
      .catch((err: unknown) => {
        if (
          controller.signal.aborted ||
          (err instanceof DOMException && err.name === 'AbortError')
        ) {
          return;
        }
        setLoadError(
          err instanceof Error
            ? err.message
            : t('social.settingsLoadFailed'),
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setProfileLoading(false);
      });
    return () => {
      controller.abort();
    };
  }, []);

  async function saveProfile(next: SocialProfile) {
    try {
      const res = await publicApiGateway.updateSocialMe<{
        profile: SocialProfile;
        backupToken?: string;
      }>({
        displayName: next.displayName,
        socialLinks: next.socialLinks,
      });
      setProfile(res.profile);
      if (res.backupToken) {
        void backupSocialHandle(res.backupToken);
      }
      saveVisitorOnboardingProfile(res.profile.displayName);
      showToast(t('common.settingsSaved'));
    } catch (err) {
      showToast(
        err instanceof Error
          ? err.message
          : t('common.saveFailed'),
        { variant: 'error' },
      );
    }
  }

  async function exportData() {
    try {
      const data = await publicApiGateway.exportSocialMe();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'album-commerce-data.json';
      a.click();
      URL.revokeObjectURL(url);
      showToast(t('social.dataExported'));
    } catch (err) {
      showToast(
        err instanceof Error
          ? err.message
          : t('social.exportFailed'),
        { variant: 'error' },
      );
    }
  }

  async function deleteAccount() {
    if (deletingIdentity) return;
    setDeletingIdentity(true);
    try {
      await publicApiGateway.deleteSocialMe();
      clearVisitorOnboardingProfile();
      await clearSocialHandleBackup();
      // 仅清理用户端命名空间与访客/Cookie 键，绝不调用 localStorage/sessionStorage.clear() 误伤同设备商家端状态
      clearRoleStorage('user');
      try {
        window.localStorage.removeItem(COOKIE_PREF_KEY);
        const arrivalKeys: string[] = [];
        for (let i = 0; i < window.sessionStorage.length; i += 1) {
          const key = window.sessionStorage.key(i);
          if (key?.startsWith('ac_arrival_click:')) arrivalKeys.push(key);
        }
        for (const key of arrivalKeys) window.sessionStorage.removeItem(key);
      } catch {
        // Ignore
      }
      try {
        for (const entry of document.cookie.split(';')) {
          const eqIndex = entry.indexOf('=');
          const cookieName = (eqIndex > -1 ? entry.slice(0, eqIndex) : entry).trim();
          if (cookieName) {
            document.cookie = `${cookieName}=; Path=/; Max-Age=0`;
          }
        }
      } catch {
        // Ignore
      }
      try {
        if ('caches' in window) {
          const keys = await window.caches.keys();
          await Promise.all(keys.map((key) => window.caches.delete(key)));
        }
      } catch {
        // Ignore
      }
      setProfile(null);
      showToast(t('social.identityDeleted'));
      window.location.replace(appPaths.home());
    } catch (err) {
      showToast(
        err instanceof Error
          ? err.message
          : t('social.deleteFailed'),
        { variant: 'error' },
      );
    } finally {
      setDeletingIdentity(false);
    }
  }

  async function requestDeleteAccount() {
    if (deletingIdentity) return;
    const keyword = t('social.deleteConfirmKeyword');
    const confirmed = await confirm({
      title: t('social.deleteConfirmTitle'),
      description: t('social.deleteConfirmWarning'),
      confirmLabel: t('social.deleteConfirmAction'),
      cancelLabel: t('common.cancel'),
      variant: 'destructive',
      requireInput: {
        label: t('social.deleteConfirmPrompt', { keyword }),
        placeholder: keyword,
        expectedText: keyword,
        acceptedTexts: [
          keyword,
          i18n.getFixedT('zh-CN')('social.deleteConfirmKeyword'),
        ],
      },
    });
    if (!confirmed) return;
    await deleteAccount();
  }

  return (
    <main className={`${styles.page} @container`}>
      {loadError ? (
        <p
          className="m-0 rounded-[var(--radius-md)] border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-xs font-medium text-destructive"
          role="alert"
        >
          {loadError}
        </p>
      ) : null}

      {/* 扁平列表分组：外层去圆角卡片，内层发丝线分隔状态块 */}
      <section className="divide-y divide-border border-y border-border bg-card sm:border">
        <div className="flex items-center justify-between gap-3 px-4 py-3.5">
          {profileLoading ? (
            <div
              aria-busy="true"
              aria-label={t('social.loadingProfile')}
              className="flex flex-1 items-center gap-3"
              role="status"
            >
              <Skeleton className="size-11 shrink-0 rounded-[var(--ac-panel-radius)]" />
              <div className="flex flex-1 flex-col gap-1.5">
                <Skeleton className="h-4 w-28" />
                <Skeleton className="h-3 w-20" />
              </div>
            </div>
          ) : (
            <div className="flex min-w-0 items-center gap-3">
              <span className="flex size-11 shrink-0 items-center justify-center rounded-[var(--ac-panel-radius)] bg-primary text-sm font-semibold text-primary-foreground">
                {(profile?.displayName || t('social.guestBuyer'))
                  .slice(0, 1)
                  .toUpperCase()}
              </span>
              <div className="min-w-0">
                <strong className="block truncate text-base font-medium text-foreground">
                  {profile?.displayName || t('social.guestBuyer')}
                </strong>
              </div>
            </div>
          )}
        </div>
        {profile ? (
          <form
            className="flex flex-wrap items-center justify-between gap-2.5 px-4 py-2.5"
            onSubmit={(event) => {
              event.preventDefault();
              const nextName = draftDisplayName.trim();
              if (!nextName || nextName === profile.displayName) return;
              void saveProfile({ ...profile, displayName: nextName });
            }}
          >
            <label
              className="shrink-0 text-sm text-foreground"
              htmlFor="profile-display-name"
            >
              {t('social.nickname')}
            </label>
            <div className="flex min-w-0 flex-1 items-center justify-end gap-2">
              <Input
                className="max-w-44"
                id="profile-display-name"
                maxLength={40}
                placeholder={t('social.nicknamePlaceholder')}
                value={draftDisplayName}
                onChange={(event) => setDraftDisplayName(event.target.value)}
              />
              <Button
                disabled={
                  !draftDisplayName.trim() ||
                  draftDisplayName.trim() === profile.displayName
                }
                size="sm"
                type="submit"
                variant="outline"
              >
                {t('social.save')}
              </Button>
            </div>
          </form>
        ) : null}
      </section>

      {/* 用户端与商家端共用的「个性化设置」公共模板组件（仅用户端开放新品上新提醒） */}
      <PersonalizationSettingsPanel defaultOpen showPushPreferences />

      {profile ? (
        <SocialLinksEditor
          value={profile.socialLinks}
          onChange={(socialLinks) => {
            void saveProfile({ ...profile, socialLinks });
          }}
        />
      ) : null}

      {/* 合规与直接操作分组 */}
      <section className="flex flex-col divide-y divide-border border-y border-border bg-card sm:border">
        {profile ? (
          <div className="px-4 py-2.5">
            <Button
              className="w-full justify-start"
              data-testid="settings-export-data"
              size="sm"
              type="button"
              variant="outline"
              onClick={() => void exportData()}
            >
              <Download className="size-4 text-muted-foreground" />
              {t('social.exportMyData')}
            </Button>
          </div>
        ) : null}
        <div className="px-4 py-2.5">
          <Button
            className="w-full justify-start"
            size="sm"
            type="button"
            variant="outline"
            onClick={() => {
              try {
                localStorage.removeItem(COOKIE_PREF_KEY);
              } catch {
                // Ignore
              }
              window.dispatchEvent(new Event('album-commerce:cookie-reset'));
              showToast(t('social.cookieResetToast'));
            }}
          >
            <Cookie className="size-4 text-muted-foreground" />
            {t('social.resetCookieConsent')}
          </Button>
        </div>
        {profile ? (
          <div className="px-4 py-2.5">
            <Button
              className="w-full justify-center"
              data-testid="settings-delete-identity"
              disabled={deletingIdentity}
              size="sm"
              type="button"
              variant="destructive"
              onClick={() => void requestDeleteAccount()}
            >
              <Trash2 className="size-4" />
              {t('social.deleteIdentity')}
            </Button>
          </div>
        ) : null}
      </section>

    </main>
  );
}

interface SavedAlbumItem {
  albumId?: string | null;
  slug: string;
  title: string;
  description: string;
  coverUrl: string | null;
  privateShare?: boolean;
  productCount?: number;
  mediaCount?: number;
  savedAt: string;
}

interface FavoriteProductItem {
  id: string;
  name: string;
  slug: string;
  summary: string | null;
  priceAmount: number | null;
  currency: string;
  availability: ProductAvailability;
  minOrderQuantity: number;
  itemNumber: string | null;
  cover: MediaView | null;
  favoritedAt: string;
}

type FavoritesTab = 'all' | 'albums' | 'products';

type FavoriteEntry =
  | { kind: 'album'; sortTime: number; album: SavedAlbumItem }
  | { kind: 'product'; sortTime: number; product: FavoriteProductItem };

// 我的收藏（相册与商品统一收藏工作台，三态 Tab 切换）
export function MyFavoritesPage() {
  const { locale, t } = useI18n();
  const { featureFlags } = useFeatureFlags();
  const [tab, setTab] = useState<FavoritesTab>('all');
  const [savedAlbums, setSavedAlbums] = useState<SavedAlbumItem[]>([]);
  const [favoriteProducts, setFavoriteProducts] = useState<FavoriteProductItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [removingKey, setRemovingKey] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    void Promise.all([
      publicApiGateway.getSavedAlbums<{ albums: SavedAlbumItem[] }>({
        signal: controller.signal,
      }),
      publicApiGateway.getFavoriteProducts<{ items: FavoriteProductItem[] }>({
        signal: controller.signal,
      }),
    ])
      .then(([albumsRes, productsRes]) => {
        if (controller.signal.aborted) return;
        setSavedAlbums(albumsRes.albums);
        setFavoriteProducts(productsRes.items);
      })
      .catch((err: unknown) => {
        if (
          controller.signal.aborted ||
          (err instanceof DOMException && err.name === 'AbortError')
        ) {
          return;
        }
        showToast(
          err instanceof Error
            ? err.message
            : t('social.favoritesLoadFailed'),
          { variant: 'error' },
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => {
      controller.abort();
    };
  }, [locale, t]);

  async function removeFavoriteAlbum(album: SavedAlbumItem) {
    const actionKey = `album:${album.slug}`;
    if (removingKey === actionKey) return;
    setRemovingKey(actionKey);
    try {
      const res = await publicApiGateway.unsaveAlbum<{ albums: SavedAlbumItem[] }>(
        album.slug,
      );
      if (album.albumId && featureFlags.reactions) {
        await publicApiGateway
          .put(
            publicApiGateway.paths.public.interactionAction(
              'favorites',
              'album',
              album.albumId,
            ),
            { favorite: false },
          )
          .catch(() => undefined);
        invalidateInteractionStateCache('album', album.albumId);
      }
      setSavedAlbums(res.albums);
      showToast(t('common.removedFavorite'));
    } catch (err) {
      showToast(
        err instanceof Error
          ? err.message
          : t('social.removeFailed'),
        { variant: 'error' },
      );
    } finally {
      setRemovingKey(null);
    }
  }

  async function removeFavoriteProduct(product: FavoriteProductItem) {
    const actionKey = `product:${product.id}`;
    if (removingKey === actionKey) return;
    setRemovingKey(actionKey);
    try {
      await publicApiGateway.put(
        publicApiGateway.paths.public.interactionAction(
          'favorites',
          'product',
          product.id,
        ),
        { favorite: false },
      );
      publicApiGateway.invalidateFavoriteProducts();
      invalidateInteractionStateCache('product', product.id);
      setFavoriteProducts((current) =>
        current.filter((item) => item.id !== product.id),
      );
      showToast(t('common.removedFavorite'));
    } catch (err) {
      showToast(
        err instanceof Error
          ? err.message
          : t('social.removeFailed'),
        { variant: 'error' },
      );
    } finally {
      setRemovingKey(null);
    }
  }

  const visibleEntries = useMemo<FavoriteEntry[]>(() => {
    const albumEntries: FavoriteEntry[] = savedAlbums.map((album) => ({
      kind: 'album',
      sortTime: Date.parse(album.savedAt) || 0,
      album,
    }));
    const productEntries: FavoriteEntry[] = favoriteProducts.map((product) => ({
      kind: 'product',
      sortTime: Date.parse(product.favoritedAt) || 0,
      product,
    }));
    if (tab === 'albums') return albumEntries;
    if (tab === 'products') return productEntries;
    return [...albumEntries, ...productEntries].sort(
      (left, right) => right.sortTime - left.sortTime,
    );
  }, [favoriteProducts, savedAlbums, tab]);

  const {
    setPage,
    pagedItems: pagedEntries,
    paginationProps: favoritesPaginationProps,
  } = useListPagination(visibleEntries, 20);

  const tabItems: Array<{ key: FavoritesTab; label: string; count: number }> = [
    {
      key: 'all',
      label: t('social.favoritesTabAll'),
      count: savedAlbums.length + favoriteProducts.length,
    },
    {
      key: 'albums',
      label: t('social.favoritesTabAlbums'),
      count: savedAlbums.length,
    },
    {
      key: 'products',
      label: t('social.favoritesTabProducts'),
      count: favoriteProducts.length,
    },
  ];

  return (
    <main className={`${styles.page} @container`}>
      <div
        aria-label={t('nav.tabFavorites')}
        className="mb-3 grid grid-cols-3 gap-1.5"
        data-testid="favorites-tabs"
        role="tablist"
      >
        {tabItems.map((item) => {
          const active = tab === item.key;
          return (
            <Button
              key={item.key}
              aria-selected={active}
              className="tabular-nums"
              data-testid={`favorites-tab-${item.key}`}
              role="tab"
              size="sm"
              type="button"
              variant={active ? 'default' : 'outline'}
              onClick={() => {
                setTab(item.key);
                setPage(1);
              }}
            >
              <span className="truncate">
                {item.label} ({item.count})
              </span>
            </Button>
          );
        })}
      </div>
      {loading ? (
        <div
          aria-busy="true"
          aria-label={t('social.loadingFavorites')}
          className="divide-y divide-border border-y border-border bg-card sm:border"
          role="status"
        >
          {[0, 1].map((i) => (
            <div key={i} aria-hidden="true" className="grid gap-2 p-4">
              <Skeleton className="h-5 w-1/2" />
              <Skeleton className="h-4 w-3/4" />
            </div>
          ))}
        </div>
      ) : visibleEntries.length === 0 ? (
        <div className="flex flex-col items-center gap-3 border-y border-border bg-card p-8 text-center sm:border">
          <Star className="size-6 text-muted-foreground" />
          <p className="m-0 max-w-xs text-balance text-sm text-muted-foreground">
            {t('social.noFavorites')}
          </p>
          <Button asChild size="sm" variant="outline">
            <Link to={appPaths.catalog()}>
              {t('common.browseCatalog')}
            </Link>
          </Button>
        </div>
      ) : (
        <ul className="m-0 list-none divide-y divide-border border-y border-border bg-card p-0 sm:border">
          {pagedEntries.map((entry) => {
            if (entry.kind === 'album') {
              const { album } = entry;
              return (
                <li key={`album-${album.slug}`} className="grid gap-2.5 p-4">
                  <div className="flex min-w-0 items-start gap-3">
                    {album.coverUrl ? (
                      <Link
                        aria-label={album.title}
                        className="aspect-square size-16 shrink-0 overflow-hidden rounded-[var(--ac-panel-radius)] bg-[var(--ac-media-bg)] sm:size-20"
                        to={appPaths.album(album.slug)}
                      >
                        <img
                          alt={album.title}
                          className="size-full object-cover"
                          loading="lazy"
                          src={album.coverUrl}
                        />
                      </Link>
                    ) : null}
                    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                      <AlbumMetaBadges
                        mediaCount={album.mediaCount ?? 0}
                        privateShare={album.privateShare}
                        productCount={album.productCount ?? 0}
                      />
                      <Link
                        className="truncate text-base font-medium text-foreground no-underline"
                        to={appPaths.album(album.slug)}
                      >
                        {album.title}
                      </Link>
                      {album.description ? (
                        <p className="m-0 line-clamp-2 text-xs text-muted-foreground">
                          {album.description}
                        </p>
                      ) : null}
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <Button asChild size="sm" variant="outline">
                      <Link to={appPaths.album(album.slug)}>
                        {t('social.openAlbum')}
                      </Link>
                    </Button>
                    <Button
                      disabled={removingKey === `album:${album.slug}`}
                      size="sm"
                      type="button"
                      variant="ghost"
                      onClick={() => void removeFavoriteAlbum(album)}
                    >
                      <Trash2 className="size-3.5" />
                      {t('social.removeFavorite')}
                    </Button>
                  </div>
                </li>
              );
            }
            const { product } = entry;
            return (
              <li key={`product-${product.id}`} className="grid gap-2.5 p-4">
                <div className="flex min-w-0 items-start gap-3">
                  {product.cover ? (
                    <Link
                      aria-label={product.name}
                      className="aspect-square size-16 shrink-0 overflow-hidden rounded-[var(--ac-panel-radius)] bg-[var(--ac-media-bg)] sm:size-20"
                      to={appPaths.product(product.slug)}
                    >
                      <MediaPreview
                        alt={product.name}
                        className="size-full object-cover"
                        loading="lazy"
                        media={product.cover}
                        variant="thumbnail"
                      />
                    </Link>
                  ) : (
                    <Link
                      aria-label={product.name}
                      className="flex aspect-square size-16 shrink-0 items-center justify-center rounded-[var(--ac-panel-radius)] border border-border/60 bg-muted/60 text-muted-foreground/60 sm:size-20"
                      to={appPaths.product(product.slug)}
                    >
                      <Package className="size-6" />
                    </Link>
                  )}
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <Link
                      className="truncate text-base font-medium text-foreground no-underline"
                      to={appPaths.product(product.slug)}
                    >
                      {product.name}
                    </Link>
                    {product.summary ? (
                      <p className="m-0 line-clamp-2 text-xs text-muted-foreground">
                        {product.summary}
                      </p>
                    ) : null}
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      <strong className="text-sm font-semibold text-foreground tabular-nums">
                        {product.priceAmount === null
                          ? t('common.contactForPrice')
                          : formatMoney(product.priceAmount, product.currency, locale)}
                      </strong>
                      <Badge
                        variant={
                          product.availability === 'available'
                            ? 'brand'
                            : product.availability === 'out_of_stock'
                              ? 'outline'
                              : 'secondary'
                        }
                      >
                        {t(`common.availability.${product.availability}`)}
                      </Badge>
                    </div>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2 pt-1">
                  <Button asChild size="sm" variant="outline">
                    <Link to={appPaths.product(product.slug)}>
                      {t('common.viewProductDetails')}
                    </Link>
                  </Button>
                  <Button
                    disabled={removingKey === `product:${product.id}`}
                    size="sm"
                    type="button"
                    variant="ghost"
                    onClick={() => void removeFavoriteProduct(product)}
                  >
                    <Trash2 className="size-3.5" />
                    {t('social.removeFavorite')}
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {!loading && visibleEntries.length > 0 ? (
        <PaginationBar {...favoritesPaginationProps} />
      ) : null}
    </main>
  );
}
