import { useEffect, useState } from "react";
import { Images, Share2, Star } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { Separator } from "@/components/ui/separator.js";
import { Skeleton } from '@/components/ui/skeleton.js';
import { showToast } from '@/components/ui/toast.js';
import { Link } from 'react-router-dom';
import { APP_ROUTES, appPaths } from '@album-commerce/contracts';
import { publicApiGateway } from '@/lib/public-api-gateway.js';
import { SharePosterDialog, type SharePosterTarget } from '@/components/share-poster-dialog.js';
import { useFeatureFlags, useI18n, usePublicSettings } from '@/design-system.js';
import { PaginationBar, useListPagination } from '@/components/pagination-bar.js';
import { cn } from '@/lib/utils.js';
import styles from "../features/public.module.css";
import { AlbumMetaBadges, type AlbumSummary, invalidateInteractionStateCache, LegalFilingNumbers, MediaPreview, StoreSocialCard } from "./shared.js";

export function StoreHomePage() {
  const { locale, t } = useI18n();
  const { settingsError, legalCompliance } = usePublicSettings();
  const { featureFlags } = useFeatureFlags();
  const [albums, setAlbums] = useState<AlbumSummary[]>([]);
  const [savedSlugs, setSavedSlugs] = useState<Set<string>>(() => new Set());
  const [pendingSlug, setPendingSlug] = useState<string | null>(null);
  const [albumsError, setAlbumsError] = useState<string | null>(null);
  const [albumsLoading, setAlbumsLoading] = useState(true);
  const [shareTarget, setShareTarget] = useState<SharePosterTarget | null>(null);
  const {
    pagedItems: pagedAlbums,
    paginationProps: albumPaginationProps,
  } = useListPagination(albums, 10);

  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([
      publicApiGateway.getAlbums<AlbumSummary[]>({ signal: controller.signal }),
      publicApiGateway
        .getSavedAlbums<{ albums: Array<{ slug: string }> }>({
          signal: controller.signal,
        })
        .catch(() => ({ albums: [] })),
    ])
      .then(([loadedAlbums, savedRes]) => {
        if (controller.signal.aborted) return;
        setAlbums(loadedAlbums);
        setSavedSlugs(new Set(savedRes.albums.map((item) => item.slug)));
      })
      .catch((reason: unknown) => {
        if (
          controller.signal.aborted ||
          (reason instanceof DOMException && reason.name === 'AbortError')
        ) {
          return;
        }
        setAlbumsError(
          reason instanceof Error
            ? reason.message
            : t('store.albumsUnavailable'),
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setAlbumsLoading(false);
      });
    return () => {
      controller.abort();
    };
  }, [locale]);

  // 收藏与独立转存统一为二态切换（无多级分润或改价链）
  async function toggleFavoriteAlbum(album: AlbumSummary) {
    if (pendingSlug === album.slug) return;
    const nextFavorite = !savedSlugs.has(album.slug);
    setPendingSlug(album.slug);
    try {
      if (nextFavorite) {
        await publicApiGateway.saveAlbum({
          slug: album.slug,
          title: album.title,
          description: album.description.slice(0, 1000),
          coverUrl: album.cover?.urls.medium ?? album.cover?.urls.original ?? null,
        });
        if (featureFlags.reactions) {
          await publicApiGateway
            .put(
              publicApiGateway.paths.public.interactionAction(
                'favorites',
                'album',
                album.id,
              ),
              { favorite: true },
            )
            .catch(() => undefined);
        }
        setSavedSlugs((current) => {
          const next = new Set(current);
          next.add(album.slug);
          return next;
        });
        showToast(t('store.savedAlbumToast', { title: album.title }));
      } else {
        await publicApiGateway.unsaveAlbum(album.slug);
        if (featureFlags.reactions) {
          await publicApiGateway
            .put(
              publicApiGateway.paths.public.interactionAction(
                'favorites',
                'album',
                album.id,
              ),
              { favorite: false },
            )
            .catch(() => undefined);
        }
        setSavedSlugs((current) => {
          const next = new Set(current);
          next.delete(album.slug);
          return next;
        });
        showToast(t('common.removedFavorite'));
      }
      invalidateInteractionStateCache('album', album.id);
    } catch {
      showToast(t('common.actionFailed'), {
        variant: 'error',
      });
    } finally {
      setPendingSlug(null);
    }
  }

  // 分享统一固定短链，打开实时拉取后端配置的分享海报弹窗
  function shareAlbumShortLink(album: AlbumSummary) {
    setShareTarget({
      title: album.title,
      targetType: 'album',
      targetKey: album.slug,
      fallbackPath: appPaths.album(album.slug),
      coverUrl: album.cover?.urls.medium ?? album.cover?.urls.original ?? null,
    });
  }

  return (
    <main className={`${styles.page} @container`}>
      {settingsError ? (
        <p className="mb-4 text-sm font-medium text-destructive" role="alert">
          {settingsError}
        </p>
      ) : null}

      <section
        className="flex flex-col gap-2.5"
        id="published-albums"
        aria-labelledby="albums-heading"
      >
        <div className="flex items-baseline gap-2">
          <h2
            className="ac-display-heading m-0 text-base text-foreground sm:text-lg"
            id="albums-heading"
          >
            {t('store.albumsFeed')}
          </h2>
          {!albumsLoading && albums.length ? (
            <span className="text-xs tabular-nums text-muted-foreground">
              {albums.length}
            </span>
          ) : null}
        </div>
        {albumsError ? (
          <div className="border border-destructive/30 bg-card p-6 text-center" role="alert">
            <h3 className="text-base font-semibold">{t('common.contentUnavailable')}</h3>
            <p className="mt-1 text-sm text-muted-foreground">{albumsError}</p>
          </div>
        ) : albumsLoading ? (
          <section
            aria-busy="true"
            aria-label={t('common.loadingAlbum')}
            className="divide-y divide-border border-y border-border bg-card"
            role="status"
          >
            {[0, 1].map((index) => (
              <div aria-hidden="true" className="grid gap-2.5 p-4" key={index}>
                <Skeleton className="aspect-[16/9] w-full rounded-[var(--ac-panel-radius)]" />
                <Skeleton className="h-4 w-2/3" />
                <Skeleton className="h-3.5 w-5/6" />
              </div>
            ))}
          </section>
        ) : albums.length ? (
          /* 外层列表式布局 + 内层发丝线分隔，消除重嵌套圆角大卡片 */
          <>
          <section
            className="divide-y divide-border border-y border-border bg-card sm:border"
            aria-label={t('store.publishedAlbums')}
          >
            {pagedAlbums.map((album) => {
              const isSaved = savedSlugs.has(album.slug);
              return (
              <article key={album.id} className="grid gap-2 p-2.5 sm:p-3.5">
                <Link
                  className="group grid gap-1.5 text-foreground no-underline"
                  to={appPaths.album(album.slug)}
                >
                  {album.cover ? (
                    <div className="aspect-[4/3] w-full overflow-hidden rounded-[var(--ac-panel-radius)] bg-[var(--ac-media-bg)]">
                      <MediaPreview
                        media={album.cover}
                        alt={album.title}
                        className="size-full object-cover transition-transform duration-300"
                        loading="lazy"
                        variant="thumbnail"
                      />
                    </div>
                  ) : null}
                  <AlbumMetaBadges
                    mediaCount={album.mediaCount ?? 0}
                    privateShare={album.privateShare}
                    productCount={album.productCount ?? 0}
                  />
                  <h3 className="ac-display-heading m-0 line-clamp-1 text-sm font-medium sm:text-base">
                    {album.title}
                  </h3>
                  {album.description ? (
                    <p className="m-0 line-clamp-2 text-xs text-muted-foreground">
                      {album.description}
                    </p>
                  ) : null}
                </Link>
                <div className="grid grid-cols-2 gap-1.5 border-t border-border/70 pt-2">
                  <Button
                    aria-pressed={isSaved}
                    data-testid={`store-album-favorite-${album.slug}`}
                    disabled={pendingSlug === album.slug}
                    size="sm"
                    type="button"
                    variant={isSaved ? 'default' : 'outline'}
                    onClick={() => void toggleFavoriteAlbum(album)}
                  >
                    <Star
                      aria-hidden="true"
                      className={cn('size-3.5 shrink-0', isSaved && 'fill-current')}
                    />
                    {isSaved ? t('common.favoriteActive') : t('common.favorite')}
                  </Button>
                  <Button
                    data-testid={`store-album-share-${album.slug}`}
                    size="sm"
                    type="button"
                    variant="secondary"
                    onClick={() => shareAlbumShortLink(album)}
                  >
                    <Share2 className="size-3.5" />
                    {t('store.shareShortLink')}
                  </Button>
                </div>
              </article>
              );
            })}
          </section>
          <div className="pt-3">
            <PaginationBar {...albumPaginationProps} />
          </div>
          </>
        ) : (
          <div className="flex flex-col items-center gap-2 border-y border-border bg-card p-8 text-center sm:border">
            <Images className="size-6 text-muted-foreground" />
            <p className="m-0 text-sm text-muted-foreground">
              {t('store.noAlbums')}
            </p>
          </div>
        )}
      </section>
      <StoreSocialCard />
      <Separator className="my-6" />
      <footer className="flex flex-wrap items-center justify-center gap-4 text-xs text-muted-foreground">
        <Link className="no-underline" to={APP_ROUTES.privacy}>
          {t('store.privacy')}
        </Link>
        <Link className="no-underline" to={APP_ROUTES.terms}>
          {t('store.terms')}
        </Link>
        <LegalFilingNumbers
          icpFilingNumber={legalCompliance.icpFilingNumber}
          policeFilingNumber={legalCompliance.policeFilingNumber}
        />
      </footer>
      <SharePosterDialog
        mode="public"
        target={shareTarget}
        onClose={() => setShareTarget(null)}
      />
    </main>
  );
}
export default StoreHomePage;
