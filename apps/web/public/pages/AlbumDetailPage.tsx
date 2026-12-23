import { useEffect, useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge.js";
import { Button } from "@/components/ui/button.js";
import { Card } from "@/components/ui/card.js";
import { Link, useLocation, useParams } from "react-router-dom";
import { hasShareEntry } from "@album-commerce/contracts";
import { publicApiGateway } from "@/lib/public-api-gateway.js";
import { PaginationBar, useListPagination } from "@/components/pagination-bar.js";
import { formatMoney } from "@/lib/locale-format.js";
import { useFeatureFlags, useI18n, usePublicSettings } from "@/design-system.js";
import styles from "../features/public.module.css";
import { AlbumMetaBadges, AlbumPricePreview, type AlbumView, MediaPreview, PublicMobileLoadingState, ErrorState, usePublicSeoAlternates, PageShareButton, ContactButton, ReactionBar, InterestBar, ImageViewer, Comments } from "./shared.js";

export function PublicAlbumPage() {
  const { slug = '' } = useParams();
  const { search } = useLocation();
  const isShareImmersive = hasShareEntry(search);
  const { locale, t } = useI18n();
  const { featureFlags } = useFeatureFlags();
  const { storeName, storeLogoUrl } = usePublicSettings();
  const [album, setAlbum] = useState<AlbumView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  usePublicSeoAlternates(Boolean(album && !album.privateShare), locale);
  useEffect(() => {
    let active = true;
    setAlbum(null);
    setError(null);
    setViewerIndex(null);
    void publicApiGateway
      .get<AlbumView>(
        publicApiGateway.paths.public.album(slug),
      )
      .then((value) => {
        if (active) {
          setAlbum(value);
          if (featureFlags.analytics) {
            void publicApiGateway
              .post(publicApiGateway.paths.public.events, {
                eventType: 'album_view',
                targetType: 'album',
                targetId: value.id,
              }).catch(() => undefined);
          }
        }
      })
      .catch(() => {
        if (active) setError(t('common.albumNotFound'));
      });
    return () => {
      active = false;
    };
  }, [featureFlags.analytics, locale, slug]);
  const imageItems = useMemo(
    () =>
      (album?.items ?? []).filter(
        (
          item,
        ): item is Extract<AlbumView['items'][number], { itemType: 'media' }> =>
          item.itemType === 'media' && item.media.kind === 'image',
      ),
    [album?.items],
  );
  const {
    pagedItems: pagedAlbumItems,
    paginationProps: albumItemsPaginationProps,
  } = useListPagination(album?.items ?? [], 20);
  if (error) return <ErrorState message={error} />;
  if (!album)
    return (
      <main className={styles.page}>
        <PublicMobileLoadingState label={t('common.loadingAlbum')} variant="album" />
      </main>
    );
  const albumProductCount = album.items.filter(
    (item) => item.itemType === 'product',
  ).length;
  const albumMediaCount = imageItems.length;
  return (
    <main className={`${styles.page} @container`}>
      {isShareImmersive && (storeName || album.privateShare) ? (
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 border-y border-border bg-card px-3.5 py-2 text-xs sm:border">
          <div className="flex items-center gap-2 font-medium text-foreground">
            {storeLogoUrl ? (
              <img
                alt=""
                className="size-5 rounded-[var(--ac-panel-radius)] object-cover"
                src={storeLogoUrl}
              />
            ) : null}
            {storeName ? <span>{storeName}</span> : null}
          </div>
          {album.privateShare ? (
            <span className="text-muted-foreground">
              {t('share.privateModeNotice')}
            </span>
          ) : null}
        </div>
      ) : null}
      <header
        className={`${styles.hero} ${styles.albumHero} ${album.cover ? styles.albumHeroWithCover : ''}`}
      >
        {album.cover ? (
          <div className="aspect-square size-[4.75rem] shrink-0 overflow-hidden rounded-[var(--ac-panel-radius)] bg-muted">
            <MediaPreview
              media={album.cover}
              alt={album.title}
              className="size-full object-cover"
              variant="thumbnail"
              sizes="80px"
            />
          </div>
        ) : null}
        <div className="flex flex-col gap-2">
          <AlbumMetaBadges
            mediaCount={albumMediaCount}
            privateShare={album.privateShare}
            productCount={albumProductCount}
          />
          <h1 className="ac-display-heading">{album.title}</h1>
          {album.description ? <p>{album.description}</p> : null}
          {!album.privateShare ? (
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <PageShareButton
                analyticsEnabled={featureFlags.analytics}
                coverUrl={album.cover?.urls.medium ?? album.cover?.urls.original ?? null}
                targetId={album.id}
                targetKey={album.slug}
                targetType="album"
                title={album.title}
              />
              {featureFlags.reactions ? (
                <ReactionBar targetType="album" targetId={album.id} />
              ) : null}
              <InterestBar
                albumSnapshot={{
                  slug: album.slug,
                  title: album.title,
                  description: album.description.slice(0, 1000),
                  coverUrl: album.cover?.urls.medium ?? album.cover?.urls.original ?? null,
                }}
                reactionsEnabled={featureFlags.reactions}
                targetId={album.id}
                targetType="album"
              />
            </div>
          ) : null}
        </div>
      </header>
      <section
        className={`${styles.grid} ${styles.albumContents}`}
        aria-label={t('common.albumItems')}
      >
        {pagedAlbumItems.map((item) =>
          item.itemType === 'media' ? (
            <figure key={`media-${item.media.id}`} className={styles.card}>
              {item.media.kind === 'image' ? (
                <button
                  aria-label={t('common.openImage', {
                    name: item.media.originalName,
                  })}
                  className={`${styles.imageButton} block aspect-square w-full overflow-hidden rounded-[var(--ac-panel-radius)] bg-muted`}
                  data-slot="button"
                  type="button"
                  onClick={() =>
                    setViewerIndex(
                      imageItems.findIndex(
                        (image) => image.media.id === item.media.id,
                      ),
                    )
                  }
                >
                  <MediaPreview
                    media={item.media}
                    alt={item.caption ?? item.media.originalName}
                    className="size-full object-cover"
                    loading="lazy"
                    variant="thumbnail"
                  />
                </button>
              ) : (
                <div className="aspect-square w-full overflow-hidden rounded-[var(--ac-panel-radius)] bg-muted">
                  <MediaPreview
                    media={item.media}
                    alt={item.caption ?? item.media.originalName}
                    className="size-full object-cover"
                  />
                </div>
              )}
              <figcaption>{item.caption}</figcaption>
            </figure>
          ) : (
            <Card
              key={`product-${item.product.id}`}
              className="flex flex-col overflow-hidden transition-shadow"
            >
              <Link
                className="group block text-foreground no-underline"
                to={`/products/${item.product.slug}?album=${encodeURIComponent(slug)}`}
              >
                {item.product.media[0] ? (
                  <div className="aspect-[4/3] w-full overflow-hidden bg-muted">
                    <MediaPreview
                      media={item.product.media[0]}
                      alt={item.product.name}
                      className="size-full object-cover transition-transform duration-300"
                      loading="lazy"
                      variant="thumbnail"
                    />
                  </div>
                ) : null}
                <div className="p-3.5 pb-1">
                  <h2 className="m-0 line-clamp-1 text-sm font-semibold text-foreground">
                    {item.product.name}
                  </h2>
                </div>
              </Link>
              <div className="flex flex-col gap-2 px-3.5 pb-3.5">
                {item.product.summary ? (
                  <p className="m-0 line-clamp-2 text-xs text-muted-foreground">
                    {item.product.summary}
                  </p>
                ) : null}
                <p className="m-0 flex flex-wrap items-center justify-between gap-1.5">
                  <strong className="text-sm font-semibold tabular-nums">
                    {item.product.priceAmount === null
                      ? t('common.contactForPrice')
                      : formatMoney(
                          item.product.priceAmount,
                          item.product.currency,
                          locale,
                        )}
                  </strong>
                  <Badge
                    variant={
                      item.product.availability === 'available'
                        ? 'brand'
                        : item.product.availability === 'out_of_stock'
                          ? 'outline'
                          : 'secondary'
                    }
                  >
                    {t(`common.availability.${item.product.availability}`)}
                  </Badge>
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <AlbumPricePreview albumSlug={slug} product={item.product} />
                  <Button asChild size="sm" variant="default">
                    <Link to={`/products/${item.product.slug}?album=${encodeURIComponent(slug)}`}>
                      {t('common.viewProductDetails')}
                    </Link>
                  </Button>
                </div>
                {featureFlags.reactions ? (
                  <div className="flex flex-wrap gap-2 pt-1">
                    <ReactionBar
                      targetType="product"
                      targetId={item.product.id}
                    />
                    <InterestBar
                      targetType="product"
                      targetId={item.product.id}
                    />
                  </div>
                ) : null}
              </div>
            </Card>
          ),
        )}
      </section>
      <div className="pt-2">
        <PaginationBar {...albumItemsPaginationProps} />
      </div>
      <ImageViewer
        allowDownload={album.allowDownload && featureFlags.downloads}
        images={imageItems}
        index={viewerIndex}
        onChange={setViewerIndex}
        onClose={() => setViewerIndex(null)}
      />
      {album.allowComments && featureFlags.comments ? (
        <Comments targetType="album" targetId={album.id} />
      ) : null}
      <ContactButton targetType="album" targetId={album.id} />
    </main>
  );
}
export default PublicAlbumPage;
