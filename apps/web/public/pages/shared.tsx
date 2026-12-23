import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { createPortal } from "react-dom";
import QRCode from "qrcode";
import { ArrowLeft, Check, ChevronDown, ChevronLeft, ChevronRight, Heart, Package, Search, Share2, Star, ThumbsDown, ThumbsUp } from "lucide-react";
import useEmblaCarousel from "embla-carousel-react";
import { Badge } from "@/components/ui/badge.js";
import { Button } from "@/components/ui/button.js";
import { Card } from "@/components/ui/card.js";
import { CloseButton } from "@/components/ui/close-button.js";
import { ImageLightbox } from "@/components/ui/image-lightbox.js";
import { SharePosterDialog, type SharePosterTarget } from "@/components/share-poster-dialog.js";
import { Input, Textarea } from "@/components/ui/input.js";
import { Select } from "@/components/ui/select.js";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table.js";
import { showToast } from "@/components/ui/toast.js";
import { cn } from "@/lib/utils.js";
import { Link } from "react-router-dom";
import { APP_ROUTES, appPaths, resolveSocialContactAction, type InteractionState, type ProductAvailability, type PublicInteractionCounts, type SocialLinkItem } from "@album-commerce/contracts";
import { resolveApiErrorMessage } from "@/lib/api-client.js";
import { publicApiGateway } from "@/lib/public-api-gateway.js";
import { usePayloadIdempotencyKey } from "@/state/useIdempotencyKey.js";
import { copyShareText } from "@/lib/file-sharing.js";
import { formatMoney, formatOrderDiscountFormula } from "@/lib/locale-format.js";
import { MobileAppShell } from "@/components/mobile-app-shell.js";
import { PaginationBar, useListPagination } from "@/components/pagination-bar.js";
import { formatSocialPlatformLabel } from "@/components/social-links-editor.js";
import { sanitizeContactHref, useFeatureFlags, useI18n, usePublicSettings } from "@/design-system.js";
import styles from "../features/public.module.css";

export function normalizeUuidParam(raw: string | null | undefined): string {
  const trimmed = (raw ?? '').trim();
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    trimmed,
  )
    ? trimmed
    : '';
}

/** 从聚合上新通知落地公开页时，按当前会话与目标去重上报一次 new_arrival_click 回流指标。 */
export function useTrackNewArrivalClick(options: {
  campaignId: string;
  targetType: 'store' | 'product';
  targetId?: string;
  enabled: boolean;
}): void {
  const { campaignId, targetType, targetId, enabled } = options;
  useEffect(() => {
    if (!campaignId || !enabled) return;
    if (targetType === 'product' && !targetId) return;
    const storageKey =
      targetType === 'product'
        ? `ac_arrival_click:${campaignId}:${targetId}`
        : `ac_arrival_click:${campaignId}`;
    try {
      if (window.sessionStorage.getItem(storageKey)) return;
      window.sessionStorage.setItem(storageKey, '1');
    } catch {
      // 无痕模式或受限存储忽略去重缓存
    }
    void publicApiGateway
      .post(publicApiGateway.paths.public.events, {
        eventType: 'new_arrival_click',
        targetType,
        ...(targetId ? { targetId } : {}),
        metadata: { campaignId },
      })
      .catch(() => undefined);
  }, [campaignId, enabled, targetId, targetType]);
}

export interface MediaView {
  id: string;
  originalName: string;
  kind: 'image' | 'video';
  mimeType: string;
  width: number;
  height: number;
  urls: { original: string; thumbnail: string | null; medium: string | null };
}

export interface ProductView {
  id: string;
  name: string;
  slug: string;
  summary: string | null;
  description: string;
  specification: string | null;
  itemNumber: string | null;
  priceAmount: number | null;
  currency: string;
  availability: ProductAvailability;
  brand: { id: string; name: string; slug: string } | null;
  minOrderQuantity: number;
  mixBatchRule: string | null;
  publicFirstPublishedAt?: string | null;
  variants: Array<{
    id: string;
    name: string;
    sku: string;
    itemNumber: string | null;
    specification: string | null;
    priceAmount: number | null;
    currency: string;
    availability: ProductAvailability;
    minOrderQuantity: number;
    mixBatchRule: string | null;
  }>;
  categories: Array<{ id: string; name: string; slug: string }>;
  tags: Array<{ id: string; name: string; slug: string }>;
  relatedAlbums: Array<{ id: string; title: string; slug: string }>;
  media: Array<MediaView & { sortOrder: number; role: string }>;
}

export interface PublicImageSearchItem {
  product: Pick<
    ProductView,
    | 'id'
    | 'name'
    | 'slug'
    | 'summary'
    | 'priceAmount'
    | 'currency'
    | 'availability'
  >;
  image: { thumbnailUrl: string; mediumUrl: string };
  similarity: number;
}

export function AlbumPricePreview({
  albumSlug,
  product,
}: {
  albumSlug: string;
  product: ProductView;
}) {
  const { locale, t } = useI18n();
  const initialQuantity = String(product.minOrderQuantity);
  const [items, setItems] = useState([
    { variantId: product.variants[0]?.id ?? '', quantity: initialQuantity },
  ]);
  const [result, setResult] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);

  async function preview() {
    if (previewing) return;
    setPreviewing(true);
    setError(null);
    setResult(null);
    try {
      const response = await publicApiGateway.post<{
        items: Array<{
          unitPriceAmount: number;
          lineTotalAmount: number;
          currency: string;
        }>;
      }>(publicApiGateway.paths.public.pricingPreview, {
        albumSlug,
        items: items.map((item) => ({
          productId: product.id,
          variantId: item.variantId || null,
          quantity: Number(item.quantity),
        })),
      });
      setResult(
        response.items.map(
          (quote) =>
            `${formatMoney(quote.unitPriceAmount, quote.currency, locale)} ${t('catalog.priceEach')} · ${formatMoney(quote.lineTotalAmount, quote.currency, locale)} ${t('catalog.priceTotal')}`,
        ),
      );
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : t('catalog.pricePreviewUnavailable'),
      );
    } finally {
      setPreviewing(false);
    }
  }

  return (
    <div
      className="mt-2 flex flex-col gap-2 rounded-[var(--ac-panel-radius)] border border-border bg-muted/25 p-2.5"
      aria-label={t('catalog.pricePreviewAriaLabel', { name: product.name })}
    >
      {items.map((item, index) => (
        <div className="flex flex-wrap items-end gap-2" key={index}>
          {product.variants.length ? (
            <label className="flex min-w-0 flex-1 flex-col gap-1 text-xs font-medium text-muted-foreground">
              {t('catalog.variant')}
              <Select
                value={item.variantId}
                onChange={(event) =>
                  setItems((current) =>
                    current.map((entry, currentIndex) =>
                      currentIndex === index
                        ? { ...entry, variantId: event.target.value }
                        : entry,
                    ),
                  )
                }
              >
                {product.variants.map((variant) => (
                  <option key={variant.id} value={variant.id}>
                    {variant.name}
                  </option>
                ))}
              </Select>
            </label>
          ) : null}
          <label className="flex w-24 flex-col gap-1 text-xs font-medium text-muted-foreground">
            {t('catalog.quantity')}
            <Input
              min="1"
              max="1000000"
              step="1"
              type="number"
              value={item.quantity}
              onChange={(event) =>
                setItems((current) =>
                  current.map((entry, currentIndex) =>
                    currentIndex === index
                      ? { ...entry, quantity: event.target.value }
                      : entry,
                  ),
                )
              }
            />
          </label>
          {items.length > 1 ? (
            <Button
              size="sm"
              type="button"
              variant="ghost"
              onClick={() =>
                setItems((current) =>
                  current.filter((_, currentIndex) => currentIndex !== index),
                )
              }
            >
              {t('catalog.removeLine')}
            </Button>
          ) : null}
        </div>
      ))}
      <div className="flex flex-wrap gap-2">
        {product.variants.length > 1 ? (
          <Button
            size="sm"
            type="button"
            variant="outline"
            onClick={() =>
              setItems((current) => {
                const nextVariant =
                  product.variants.find(
                    (v) => !current.some((entry) => entry.variantId === v.id),
                  ) ?? product.variants[0];
                return [
                  ...current,
                  { variantId: nextVariant?.id ?? '', quantity: initialQuantity },
                ];
              })
            }
          >
            {t('catalog.addMixedVariant')}
          </Button>
        ) : null}
        <Button disabled={previewing} size="sm" type="button" variant="outline" onClick={() => void preview()}>
          {t('catalog.previewPrice')}
        </Button>
      </div>
      {result ? (
        <div className="flex flex-col gap-0.5 text-xs font-medium text-foreground tabular-nums" role="status">
          {result.map((line) => (
            <p className="m-0" key={line}>{line}</p>
          ))}
        </div>
      ) : null}
      {error ? <p className="m-0 text-xs font-medium text-destructive" role="alert">{error}</p> : null}
    </div>
  );
}

export interface AlbumView {
  id: string;
  title: string;
  slug: string;
  description: string;
  privateShare: boolean;
  allowComments: boolean;
  allowDownload: boolean;
  cover: MediaView | null;
  items: Array<
    | {
        itemType: 'media';
        sortOrder: number;
        caption: string | null;
        media: MediaView;
      }
    | {
        itemType: 'product';
        sortOrder: number;
        caption: string | null;
        product: ProductView;
      }
  >;
}

export interface AlbumSummary {
  id: string;
  title: string;
  slug: string;
  description: string;
  privateShare?: boolean;
  productCount?: number;
  mediaCount?: number;
  cover: MediaView | null;
}

/** 相册元信息小标签组：统一样式展示「批发直采/私密专属」与「N 款商品 · N 张图」统计标签。 */
export function AlbumMetaBadges({
  privateShare = false,
  productCount,
  mediaCount,
  className,
}: {
  privateShare?: boolean;
  productCount: number;
  mediaCount: number;
  className?: string;
}) {
  const { t } = useI18n();
  return (
    <div
      className={cn('flex flex-wrap items-center gap-1.5', className)}
      data-testid="album-meta-badges"
    >
      <Badge variant="brand">
        {privateShare ? t('album.privateBadge') : t('album.catalogBadge')}
      </Badge>
      <Badge className="tabular-nums" variant="secondary">
        {t('album.itemStats', {
          products: productCount,
          media: mediaCount,
        })}
      </Badge>
    </div>
  );
}

export interface PublicProductSearchResult {
  items: ProductView[];
  meta: {
    page: number;
    pageSize: number;
    total: number;
    hasNext: boolean;
  };
}

export interface PublicSettings {
  storeName?: string;
  logoUrl?: string | null;
  socialLinks?: SocialLinkItem[];
  locale?: 'zh-CN' | 'en-US';
  stripeConfigured?: boolean;
  featureFlags?: {
    comments?: boolean;
    analytics?: boolean;
    reactions?: boolean;
    downloads?: boolean;
    stripePayment?: boolean;
  };
}

export interface PublicComment {
  id: string;
  displayName: string;
  body: string;
  createdAt: string;
}

export function MediaPreview({
  media,
  alt,
  loading,
  className,
  draggable,
  variant = 'medium',
  sizes,
}: {
  media: MediaView;
  alt: string;
  loading?: 'lazy' | 'eager';
  className?: string;
  draggable?: boolean;
  variant?: 'thumbnail' | 'medium';
  sizes?: string;
}) {
  if (media.kind === 'video') {
    return (
      <video
        aria-label={alt}
        className={className}
        controls
        poster={media.urls.thumbnail ?? undefined}
        preload="metadata"
        src={media.urls.medium ?? media.urls.original}
      />
    );
  }
  const thumbUrl = media.urls.thumbnail;
  const mediumUrl = media.urls.medium;
  const src =
    variant === 'thumbnail'
      ? (thumbUrl ?? mediumUrl ?? media.urls.original)
      : (mediumUrl ?? media.urls.original);
  const srcSet =
    thumbUrl && mediumUrl ? `${thumbUrl} 480w, ${mediumUrl} 1600w` : undefined;
  const resolvedSizes =
    sizes ?? (variant === 'thumbnail' ? '(max-width: 640px) 50vw, 480px' : '100vw');
  return (
    <img
      alt={alt}
      className={className}
      draggable={draggable}
      loading={loading}
      sizes={srcSet ? resolvedSizes : undefined}
      src={src}
      srcSet={srcSet}
    />
  );
}

export function ProductMediaGallery({
  media,
  productName,
  onOpenImage,
}: {
  media: MediaView[];
  productName: string;
  onOpenImage: (mediaId: string) => void;
}) {
  const { t } = useI18n();
  const [emblaRef, emblaApi] = useEmblaCarousel({ loop: media.length > 1 });
  const [selectedIndex, setSelectedIndex] = useState(0);
  const mediaKey = media.map((item) => item.id).join(',');

  useEffect(() => {
    if (!emblaApi) return;
    const onSelect = () => setSelectedIndex(emblaApi.selectedScrollSnap());
    onSelect();
    emblaApi.on('select', onSelect);
    emblaApi.on('reInit', onSelect);
    return () => {
      emblaApi.off('select', onSelect);
      emblaApi.off('reInit', onSelect);
    };
  }, [emblaApi]);

  useEffect(() => {
    setSelectedIndex(0);
    emblaApi?.scrollTo(0);
  }, [emblaApi, mediaKey]);

  if (!media.length) return null;

  return (
    <div className="flex flex-col gap-3">
      <div className="relative overflow-hidden rounded-[var(--ac-panel-radius)] border border-border bg-muted/50 shadow-xs">
        <div ref={emblaRef} className="overflow-hidden">
          <div className="flex">
            {media.map((item) => (
              <div
                key={item.id}
                className="min-w-0 shrink-0 grow-0 basis-full"
              >
                {item.kind === 'video' ? (
                  <div className="aspect-square max-h-[70dvh] w-full overflow-hidden bg-[var(--ac-media-stage)]">
                    <MediaPreview
                      media={item}
                      alt={productName}
                      className="size-full max-h-[70dvh] object-contain"
                      loading="lazy"
                    />
                  </div>
                ) : (
                  <button
                    aria-label={t('common.openImage', { name: productName })}
                    className={`${styles.imageButton} block aspect-square max-h-[70dvh] w-full overflow-hidden bg-[var(--ac-media-stage)]`}
                    data-slot="button"
                    type="button"
                    onClick={() => onOpenImage(item.id)}
                  >
                    <MediaPreview
                      media={item}
                      alt={productName}
                      className="size-full max-h-[70dvh] object-contain"
                      loading="lazy"
                    />
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
        {media.length > 1 ? (
          <>
            <Button
              aria-label={t('common.previousMedia')}
              className="absolute top-1/2 left-3 size-9 min-h-0 -translate-y-1/2 rounded-full bg-background/85 backdrop-blur-md"
              size="icon"
              type="button"
              variant="outline"
              onClick={() => emblaApi?.scrollPrev()}
            >
              <ChevronLeft className="size-4" />
            </Button>
            <Button
              aria-label={t('common.nextMedia')}
              className="absolute top-1/2 right-3 size-9 min-h-0 -translate-y-1/2 rounded-full bg-background/85 backdrop-blur-md"
              size="icon"
              type="button"
              variant="outline"
              onClick={() => emblaApi?.scrollNext()}
            >
              <ChevronRight className="size-4" />
            </Button>
            <div className="pointer-events-none absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-[var(--ac-dark-pill-bg)] px-2.5 py-1 backdrop-blur-xs">
              {media.map((item, index) => (
                <span
                  key={item.id}
                  className={
                    index === selectedIndex
                      ? 'h-1.5 w-4 rounded-full bg-[var(--ac-media-indicator)] transition-all'
                      : 'size-1.5 rounded-full bg-[var(--ac-media-indicator-muted)] transition-all'
                  }
                />
              ))}
            </div>
          </>
        ) : null}
      </div>
      {media.length > 1 ? (
        <div className="flex gap-2 overflow-x-auto pb-1">
          {media.map((item, index) => (
            <button
              aria-label={t('common.selectMedia', { index: index + 1 })}
              data-slot="thumb-button"
              key={item.id}
              type="button"
              onClick={() => emblaApi?.scrollTo(index)}
              className={`relative aspect-square size-16 shrink-0 overflow-hidden rounded-[var(--ac-panel-radius)] border p-0 transition-all ${
                index === selectedIndex
                  ? 'border-primary ring-2 ring-primary/25'
                  : 'border-border opacity-70'
              }`}
            >
              {item.kind === 'video' ? (
                <span className="flex size-full items-center justify-center bg-muted text-xs font-medium text-muted-foreground">
                  Video
                </span>
              ) : (
                <MediaPreview
                  media={item}
                  alt={productName}
                  className="size-full object-cover"
                  loading="lazy"
                  variant="thumbnail"
                  sizes="64px"
                />
              )}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function PublicMobileLoadingState({
  label,
  variant = 'album',
}: {
  label: string;
  variant?: 'album' | 'product' | 'order' | 'share';
}) {
  if (variant === 'product') {
    return (
      <div aria-busy="true" aria-label={label} className={styles.loadingState} role="status">
        <span aria-hidden="true" className={styles.skeletonButtonPill} />
        <span aria-hidden="true" className={styles.loadingImage} />
        <span aria-hidden="true" className={styles.loadingLine} />
        <span aria-hidden="true" className={styles.loadingLineShort} />
        <div aria-hidden="true" className={styles.skeletonDetailActions}>
          <span className={styles.skeletonButtonPill} />
          <span className={styles.skeletonButtonPill} />
        </div>
      </div>
    );
  }
  if (variant === 'order' || variant === 'share') {
    return (
      <div aria-busy="true" aria-label={label} className={styles.card} role="status">
        <span aria-hidden="true" className={styles.skeletonButtonPill} />
        <span aria-hidden="true" className={styles.loadingLine} />
        <span aria-hidden="true" className={styles.loadingLineShort} />
        <span aria-hidden="true" className={styles.loadingLine} />
      </div>
    );
  }
  return (
    <div aria-busy="true" aria-label={label} className={styles.loadingState} role="status">
      <span aria-hidden="true" className={styles.skeletonButtonPill} />
      <span aria-hidden="true" className={styles.loadingLine} />
      <span aria-hidden="true" className={styles.loadingLineShort} />
      <section aria-hidden="true" className={styles.catalogLoading}>
        {[0, 1].map((index) => (
          <div className={styles.catalogLoadingCard} key={index}>
            <span className={styles.catalogLoadingImage} />
            <span className={styles.catalogLoadingLine} />
            <span className={styles.catalogLoadingLineShort} />
          </div>
        ))}
      </section>
    </div>
  );
}

export function PublicMobileShell() {
  return <MobileAppShell mode="public" />;
}

export type ProductDisplayMode =
  | 'table'
  | 'gallery'
  | 'storefront'
  | 'threeColumn'
  | 'singleImageList'
  | 'largeImage'
  | 'feed'
  | 'multiImageList';

export function isRecentPublicArrival(
  publicFirstPublishedAt?: string | null,
): boolean {
  if (!publicFirstPublishedAt) return false;
  const publishedMs = Date.parse(publicFirstPublishedAt);
  if (!Number.isFinite(publishedMs)) return false;
  const sevenDaysMs = 7 * 24 * 60 * 60 * 1_000;
  return Date.now() - publishedMs <= sevenDaysMs && publishedMs <= Date.now() + 60_000;
}

export function ProductResults({
  products,
  mode,
}: {
  products: ProductView[];
  mode: ProductDisplayMode;
}) {
  const { t } = useI18n();
  if (mode === 'table') {
    return (
      <div className="flex flex-col gap-2">
        <Table
          aria-label={t('common.productCatalog')}
          className="sm:min-w-[42rem]"
          wrapperAriaLabel={t('common.productCatalog')}
          wrapperRole="region"
          wrapperTabIndex={0}
        >
          <TableHeader>
            <TableRow>
              <TableHead>{t('common.products')}</TableHead>
              <TableHead>{t('common.catalogDetails')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {products.map((product) => (
              <TableRow key={product.id}>
                <TableCell className="sm:w-40" primary>
                  {product.media[0] ? (
                    <Link
                      className="mb-2 block overflow-hidden rounded-[var(--ac-panel-radius)] border border-border bg-muted max-sm:mb-1.5 max-sm:w-20"
                      to={`/products/${product.slug}`}
                      aria-label={product.name}
                    >
                      <div className="aspect-square w-20 overflow-hidden sm:w-24">
                        <MediaPreview
                          media={product.media[0]}
                          alt={product.name}
                          className="size-full object-cover"
                          loading="lazy"
                          variant="thumbnail"
                          sizes="96px"
                        />
                      </div>
                    </Link>
                  ) : null}
                  <Link
                    className="font-semibold text-foreground no-underline"
                    to={`/products/${product.slug}`}
                  >
                    <strong>{product.name}</strong>
                  </Link>
                  {isRecentPublicArrival(product.publicFirstPublishedAt) ? (
                    <Badge className="mt-1 w-fit text-[10px]" variant="brand">
                      {t('catalog.newBadge')}
                    </Badge>
                  ) : null}
                </TableCell>
                <TableCell>
                  <ProductInformation product={product} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <p className="m-0 hidden text-right text-xs text-muted-foreground sm:block">
          {t('catalog.scrollHint')}
        </p>
      </div>
    );
  }

  const resultClasses: Record<
    Exclude<ProductDisplayMode, 'table'>,
    string | undefined
  > = {
    gallery: styles.gallery,
    storefront: styles.storefront,
    threeColumn: styles.threeColumn,
    singleImageList: styles.singleImageList,
    largeImage: styles.largeImage,
    feed: styles.feed,
    multiImageList: styles.multiImageList,
  };

  return (
    <section
      aria-label={
        mode === 'gallery'
          ? t('common.productGallery')
          : t('common.storefrontProducts')
      }
      className={resultClasses[mode]}
    >
      {products.map((product) => {
        const imageMedia = product.media.filter(
          (media) => media.kind === 'image',
        );
        return (
          <article key={product.id} className={styles.productCard}>
            {mode === 'multiImageList' && imageMedia.length ? (
              <div className={styles.multiImageGallery}>
                {imageMedia.map((media) => (
                  <Link
                    className={styles.multiImageThumb}
                    key={media.id}
                    to={`/products/${product.slug}`}
                  >
                    <MediaPreview
                      media={media}
                      alt={product.name}
                      className="size-full object-cover"
                      loading="lazy"
                      variant="thumbnail"
                    />
                  </Link>
                ))}
              </div>
            ) : product.media[0] ? (
              <Link
                className={styles.productMediaLink}
                to={`/products/${product.slug}`}
                aria-label={product.name}
              >
                <div className={styles.productMedia}>
                  <MediaPreview
                    media={product.media[0]}
                    alt={product.name}
                    className="size-full object-cover"
                    loading="lazy"
                    variant="thumbnail"
                  />
                </div>
              </Link>
            ) : (
              <Link
                className={styles.productMediaLink}
                to={`/products/${product.slug}`}
                aria-label={product.name}
              >
                <div className="flex aspect-square w-full flex-col items-center justify-center gap-1.5 rounded-lg border border-border/60 bg-muted/60 p-3 text-center">
                  <Package className="size-7 stroke-[1.4] text-muted-foreground/55" />
                  {product.itemNumber ? (
                    <span className="max-w-full truncate rounded bg-card/85 px-2 py-0.5 font-mono text-[10px] font-medium text-muted-foreground">
                      #{product.itemNumber}
                    </span>
                  ) : null}
                </div>
              </Link>
            )}
            <Link className={styles.productTitle} to={`/products/${product.slug}`}>
              <h2>{product.name}</h2>
            </Link>
            {isRecentPublicArrival(product.publicFirstPublishedAt) ? (
              <Badge className="w-fit text-[10px]" variant="brand">
                {t('catalog.newBadge')}
              </Badge>
            ) : null}
            <ProductInformation product={product} compact />
          </article>
        );
      })}
    </section>
  );
}

export function ProductInformation({
  product,
  compact = false,
  selectedVariantId,
  onSelectVariant,
}: {
  product: ProductView;
  compact?: boolean;
  selectedVariantId?: string;
  onSelectVariant?: (variantId: string) => void;
}) {
  const { locale, t } = useI18n();
  const {
    pagedItems: pagedVariants,
    paginationProps: variantsPaginationProps,
  } = useListPagination(product.variants, 10);
  const categories = [...product.categories, ...product.tags]
    .map((item) => item.name)
    .join(' · ');
  const price =
    product.priceAmount === null
      ? t('common.contactForPrice')
      : formatMoney(product.priceAmount, product.currency, locale);
  const availability = t(`common.availability.${product.availability}`);
  if (compact) {
    return (
      <div className={`${styles.productInformation} mt-1 flex flex-col gap-1.5`}>
        {product.summary ? (
          <p className="m-0 line-clamp-2 text-xs text-muted-foreground">
            {product.summary}
          </p>
        ) : null}
        <p className="m-0 flex flex-wrap items-center justify-between gap-1.5">
          <strong className="text-sm font-bold text-foreground tabular-nums">
            {price}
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
            {availability}
          </Badge>
        </p>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground tabular-nums">
          <span>
            {t('common.moq')} {product.minOrderQuantity}
          </span>
          {product.itemNumber ? (
            <span className="truncate font-mono">#{product.itemNumber}</span>
          ) : null}
        </div>
      </div>
    );
  }
  return (
    <div className={styles.productInformation}>
      {product.summary ? <p>{product.summary}</p> : null}
      {product.description ? <p>{product.description}</p> : null}
      <dl
        className={`${styles.productPriceLine} ${styles.productPriceFeatured}`}
      >
        <div>
          <dt>{t('common.price')}</dt>
          <dd>{price}</dd>
        </div>
        <div>
          <dt>{t('common.availability')}</dt>
          <dd>{availability}</dd>
        </div>
      </dl>
      <dl>
        {product.itemNumber ? (
          <>
            <dt>{t('common.itemNumber')}</dt>
            <dd>{product.itemNumber}</dd>
          </>
        ) : null}
        {product.brand ? (
          <>
            <dt>{t('common.brand')}</dt>
            <dd>{product.brand.name}</dd>
          </>
        ) : null}
        {product.specification ? (
          <>
            <dt>{t('common.specification')}</dt>
            <dd>{product.specification}</dd>
          </>
        ) : null}
        <dt>{t('common.minimumOrder')}</dt>
        <dd>{product.minOrderQuantity}</dd>
        {product.mixBatchRule ? (
          <>
            <dt>{t('common.mixBatchRule')}</dt>
            <dd>{product.mixBatchRule}</dd>
          </>
        ) : null}
        {categories ? (
          <>
            <dt>{t('common.categoriesAndTags')}</dt>
            <dd>{categories}</dd>
          </>
        ) : null}
      </dl>
      {product.variants.length ? (
        <section
          aria-label={t('common.variants')}
          className="-mx-3 mt-4 border-t border-border pt-3.5 @xl:-mx-4"
        >
          <h3 className="m-0 px-3 text-sm font-semibold text-foreground @xl:px-4">
            {t('common.variants')}
          </h3>
          <ul className="m-0 mt-2.5 flex list-none flex-col divide-y divide-border border-y border-border bg-secondary p-0">
            {pagedVariants.map((variant) => {
              const summaryText =
                `${variant.name} · ${t('common.sku')} ${variant.sku}` +
                (variant.itemNumber ? ` · ${variant.itemNumber}` : '') +
                (variant.specification ? ` · ${variant.specification}` : '') +
                (variant.priceAmount === null
                  ? ''
                  : ` · ${formatMoney(variant.priceAmount, variant.currency, locale)}`) +
                ` · ${t(`common.availability.${variant.availability}`)} · ${t('common.moq')} ${variant.minOrderQuantity}` +
                (variant.mixBatchRule ? ` · ${variant.mixBatchRule}` : '');
              if (!onSelectVariant) {
                return (
                  <li
                    className="px-3 py-2.5 text-sm leading-relaxed text-foreground @xl:px-4"
                    key={variant.sku}
                  >
                    {summaryText}
                  </li>
                );
              }
              const isUnavailable =
                variant.availability === 'out_of_stock' ||
                variant.availability === 'contact_for_price';
              const isSelected = selectedVariantId === variant.id;
              return (
                <li className="p-0" key={variant.sku}>
                  <button
                    aria-pressed={isSelected}
                    className={cn(
                      'flex w-full cursor-pointer items-center justify-between gap-2 border-l-[3px] px-3 py-2.5 text-left text-sm leading-relaxed transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring @xl:px-4',
                      isSelected
                        ? 'border-l-primary bg-primary/10 font-medium text-foreground'
                        : 'border-l-transparent bg-transparent text-foreground hover:bg-muted/70',
                      isUnavailable && 'cursor-not-allowed opacity-50 hover:bg-transparent',
                    )}
                    data-slot="variant-option"
                    data-testid={`product-variant-option-${variant.sku}`}
                    disabled={isUnavailable}
                    type="button"
                    onClick={() => onSelectVariant(variant.id)}
                  >
                    <span className="min-w-0 flex-1">{summaryText}</span>
                    {isSelected ? (
                      <Check aria-hidden="true" className="size-4 shrink-0 text-[var(--ac-link-color)]" />
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="px-3 pt-2 @xl:px-4">
            <PaginationBar {...variantsPaginationProps} />
          </div>
        </section>
      ) : null}
    </div>
  );
}

export function ErrorState({ message }: { message: string }) {
  const { t } = useI18n();
  return (
    <main className={`${styles.page} @container`}>
      <Card className="mx-auto mt-4 flex max-w-md flex-col items-center gap-3 p-7 text-center" role="alert">
        <div className="flex size-12 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <Package className="size-6" />
        </div>
        <h1 className="ac-display-heading m-0 text-xl text-foreground">
          {t('common.contentUnavailable')}
        </h1>
        <p className="m-0 text-sm text-muted-foreground">{message}</p>
        <div className="mt-1 flex flex-wrap justify-center gap-2">
          <Button asChild size="sm">
            <Link to="/">
              <ArrowLeft className="size-4" />
              {t('common.backToStore')}
            </Link>
          </Button>
          <Button asChild size="sm" variant="outline">
            <Link to={appPaths.catalog()}>
              <Search className="size-4" />
              {t('common.browseCatalog')}
            </Link>
          </Button>
        </div>
      </Card>
    </main>
  );
}

// 纯私域经营站：不注入 canonical / hreflang 等搜索引擎索引标签，仅同步文档语言属性
export function usePublicSeoAlternates(enabled: boolean, locale: string): void {
  useEffect(() => {
    if (!enabled) return undefined;
    const previousHtmlLanguage = document.documentElement.lang;
    document.documentElement.lang = locale;
    return () => {
      document.documentElement.lang = previousHtmlLanguage;
    };
  }, [enabled, locale]);
}

export function PageShareButton({
  title,
  targetType,
  targetId,
  targetKey,
  coverUrl,
}: {
  title: string;
  targetType: 'album' | 'product';
  targetId: string;
  targetKey?: string;
  coverUrl?: string | null;
  analyticsEnabled?: boolean;
}) {
  const { t } = useI18n();
  const [shareTarget, setShareTarget] = useState<SharePosterTarget | null>(null);

  return (
    <>
      <Button
        data-testid={`public-share-btn-${targetType}`}
        size="sm"
        type="button"
        variant="outline"
        onClick={() =>
          setShareTarget({
            title,
            targetType,
            targetKey: targetKey ?? targetId,
            coverUrl: coverUrl ?? null,
          })
        }
      >
        <Share2 className="size-3.5" />
        {t('common.share')}
      </Button>
      <SharePosterDialog
        mode="public"
        target={shareTarget}
        onClose={() => setShareTarget(null)}
      />
    </>
  );
}

/** 首页/搜款页轻量店铺社媒名片：直接由店铺公开设置解析深链（不走询价绑定的点击接口，不新增埋点）。 */
export function StoreSocialCard() {
  const { locale, t } = useI18n();
  const { storeSocialLinks } = usePublicSettings();
  const entries = storeSocialLinks
    .map((item) => ({ item, action: resolveSocialContactAction(item) }))
    .filter(
      (entry): entry is { item: SocialLinkItem; action: NonNullable<typeof entry.action> } =>
        entry.action !== null,
    );
  if (entries.length === 0) return null;
  return (
    <section
      className="flex flex-wrap items-center gap-2 border-y border-border bg-card px-4 py-2.5 sm:border"
      data-testid="store-social-card"
    >
      <span className="text-xs font-semibold text-foreground">
        {t('common.contactStore')}
      </span>
      {entries.map(({ item, action }, idx) =>
        action.mode === 'url' ? (
          <Button asChild key={`${item.platform}-${idx}`} size="sm" variant="outline">
            <a
              href={sanitizeContactHref(action.url) ?? undefined}
              rel="noopener noreferrer"
              target={/^https?:/i.test(action.url) ? '_blank' : undefined}
            >
              {formatSocialPlatformLabel(item.platform, locale)}
            </a>
          </Button>
        ) : (
          <Button
            key={`${item.platform}-${idx}`}
            size="sm"
            type="button"
            variant="outline"
            onClick={() => {
              void copyShareText(action.copyValue).then((copied) =>
                showToast(
                  copied
                    ? t('social.copiedHandle', { value: action.copyValue })
                    : `${formatSocialPlatformLabel(item.platform, locale)}: ${action.copyValue}`,
                ),
              );
            }}
          >
            {formatSocialPlatformLabel(item.platform, locale)}
          </Button>
        ),
      )}
    </section>
  );
}

export function ContactButton({
  targetType,
  targetId,
  nested = false,
}: {
  targetType: 'album' | 'product';
  targetId: string;
  nested?: boolean;
}) {
  const { locale, t } = useI18n();
  const { storeSocialLinks } = usePublicSettings();
  const [pendingContactIdx, setPendingContactIdx] = useState<number | null>(null);
  const [submittingInquiry, setSubmittingInquiry] = useState(false);
  const inquiryIdem = usePayloadIdempotencyKey();
  async function contact(item: SocialLinkItem, socialIndex: number) {
    if (pendingContactIdx === socialIndex) return;
    setPendingContactIdx(socialIndex);
    try {
      const result = await publicApiGateway.post<{
        url: string | null;
        copyValue?: string | null;
      }>(publicApiGateway.paths.public.contactClicks, {
        targetType,
        targetId,
        channel: item.platform,
        socialIndex,
      });
      if (result.url) {
        const safeHref = sanitizeContactHref(result.url);
        if (!safeHref) {
          showToast(t('common.contactUnavailable'), { variant: 'error' });
          return;
        }
        // http(s) 外链新开页签保留当前浏览上下文；tel:/mailto: 仍在当前页触发系统处理器
        if (/^https?:/i.test(safeHref)) {
          const opened = window.open(safeHref, '_blank', 'noopener,noreferrer');
          if (!opened) window.location.assign(safeHref);
        } else {
          window.location.assign(safeHref);
        }
        return;
      }
      const handleValue = result.copyValue?.trim() || item.handleOrUrl.trim();
      if (handleValue) {
        const copied = await copyShareText(handleValue);
        showToast(
          copied
            ? t('social.copiedHandle', { value: handleValue })
            : `${formatSocialPlatformLabel(item.platform, locale)}: ${handleValue}`,
        );
        return;
      }
      showToast(t('common.contactUnavailable'), { variant: 'error' });
    } catch (error) {
      showToast(
        resolveApiErrorMessage(error, t('common.contactUnavailable')),
        { variant: 'error' },
      );
    } finally {
      setPendingContactIdx(null);
    }
  }
  async function submitInquiry(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submittingInquiry) return;
    setSubmittingInquiry(true);
    const form = event.currentTarget;
    const values = new FormData(form);
    const payload = {
      targetType,
      targetId,
      name: values.get('name'),
      contact: values.get('contact'),
      message: values.get('message'),
      consent: true,
    };
    try {
      await publicApiGateway.postIdempotent(
        publicApiGateway.paths.public.leads,
        payload,
        inquiryIdem.getKey(payload),
      );
      inquiryIdem.reset();
      form.reset();
      showToast(t('common.inquirySent'));
    } catch (error) {
      showToast(
        resolveApiErrorMessage(error, t('common.contactUnavailable')),
        { variant: 'error' },
      );
    } finally {
      setSubmittingInquiry(false);
    }
  }
  return (
    <section
      className={cn(
        'flex w-full flex-col gap-3',
        nested
          ? 'bg-card p-4 @xl:p-5'
          : 'border-y border-border bg-card p-4 sm:border @xl:p-5',
      )}
    >
      {storeSocialLinks.length > 0 ? (
        <div className="flex flex-col gap-2">
          <span className="text-sm font-semibold text-foreground">
            {t('common.contactStore')}
          </span>
          <div className="flex flex-wrap gap-2" data-testid="store-social-links">
            {storeSocialLinks.map((item, idx) => (
              <Button
                disabled={pendingContactIdx === idx}
                key={`${item.platform}-${item.handleOrUrl}-${idx}`}
                size="sm"
                type="button"
                variant="outline"
                onClick={() => void contact(item, idx)}
              >
                {`${formatSocialPlatformLabel(item.platform, locale)}: ${item.handleOrUrl}`}
              </Button>
            ))}
          </div>
        </div>
      ) : null}
      {/* 询价入口：与评论一致的整行横幅，点击展开/收起 */}
      <details
        className={cn(
          'group',
          storeSocialLinks.length > 0 && 'border-t border-border pt-3.5',
        )}
        data-testid="inquiry-banner"
      >
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-sm font-semibold text-foreground">
          <span>{t('common.sendInquiry')}</span>
          <ChevronDown
            aria-hidden="true"
            className="size-4 shrink-0 text-muted-foreground transition-transform duration-200 group-open:rotate-180"
          />
        </summary>
        <form className="mt-3 flex flex-col gap-3" onSubmit={submitInquiry}>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
            {t('common.name')}
            <Input autoComplete="name" maxLength={120} name="name" />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
            {t('common.inquiryContact')}
            <Input
              autoComplete="email"
              maxLength={200}
              name="contact"
              required
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
            {t('common.inquiryMessage')}
            <Textarea maxLength={2_000} name="message" rows={4} />
          </label>
          <p className="m-0 text-xs text-muted-foreground">
            {t('common.inquiryConsent')}{' '}
            <Link className="underline text-foreground" to={APP_ROUTES.privacy}>
              {t('store.privacy')}
            </Link>
            {t('common.termsJoiner')}
            <Link className="underline text-foreground" to={APP_ROUTES.terms}>
              {t('store.terms')}
            </Link>
          </p>
          <div>
            <Button disabled={submittingInquiry} size="sm" type="submit">{t('common.submitInquiry')}</Button>
          </div>
        </form>
      </details>
    </section>
  );
}

// 同目标 ReactionBar 与 InterestBar 共享交互状态短缓存，避免同页并发重复请求与访客 Cookie 竞争
const interactionStateCache = new Map<
  string,
  { expiresAt: number; promise: Promise<InteractionState> }
>();

export function invalidateInteractionStateCache(
  targetType: 'album' | 'product',
  targetId: string,
): void {
  interactionStateCache.delete(`${targetType}:${targetId}`);
}

function loadSharedInteractionState(
  targetType: 'album' | 'product',
  targetId: string,
): Promise<InteractionState> {
  const key = `${targetType}:${targetId}`;
  const cached = interactionStateCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.promise;
  }
  const promise = publicApiGateway.get<InteractionState>(
    publicApiGateway.paths.public.interactionState(targetType, targetId),
  ).catch((error) => {
    if (interactionStateCache.get(key)?.promise === promise) {
      interactionStateCache.delete(key);
    }
    throw error;
  });
  interactionStateCache.set(key, {
    expiresAt: Date.now() + 5_000,
    promise,
  });
  return promise;
}

export function ReactionBar({
  targetType,
  targetId,
}: {
  targetType: 'album' | 'product';
  targetId: string;
}) {
  const { t } = useI18n();
  const [value, setValue] = useState<string | null>(null);
  const [likeCount, setLikeCount] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  useEffect(() => {
    let active = true;
    void loadSharedInteractionState(targetType, targetId)
      .then((state) => {
        if (!active) return;
        setValue(state.reaction);
        setLikeCount(state.counts?.like ?? 0);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [targetId, targetType]);

  async function setReaction(next: 'like' | 'dislike' | null) {
    if (submitting) return;
    setSubmitting(true);
    try {
      const result = await publicApiGateway.put<{
        value: string | null;
        counts?: PublicInteractionCounts;
      }>(
        publicApiGateway.paths.public.reaction(targetType, targetId),
        { value: next },
      );
      interactionStateCache.delete(`${targetType}:${targetId}`);
      setValue(result.value);
      if (result.counts) {
        setLikeCount(result.counts.like);
      }
      showToast(
        result.value === 'like'
          ? t('common.liked')
          : result.value === 'dislike'
            ? t('common.disliked')
            : t('common.clearedReaction'),
      );
    } catch {
      showToast(t('common.actionFailed'), {
        variant: 'error',
      });
    } finally {
      setSubmitting(false);
    }
  }
  return (
    <div className={styles.reactions}>
      <Button
        aria-pressed={value === 'like'}
        disabled={submitting}
        size="sm"
        type="button"
        variant={value === 'like' ? 'default' : 'outline'}
        onClick={() => void setReaction(value === 'like' ? null : 'like')}
      >
        <ThumbsUp
          aria-hidden="true"
          className={cn('size-3.5 shrink-0', value === 'like' && 'fill-current')}
        />
        <span>{t('common.like')}</span>
        {likeCount > 0 ? (
          <span
            className="ml-0.5 text-[11px] tabular-nums opacity-95"
            data-testid="reaction-like-count"
          >
            {likeCount}
          </span>
        ) : null}
      </Button>
      <Button
        aria-pressed={value === 'dislike'}
        disabled={submitting}
        size="sm"
        type="button"
        variant={value === 'dislike' ? 'default' : 'outline'}
        onClick={() => void setReaction(value === 'dislike' ? null : 'dislike')}
      >
        <ThumbsDown
          aria-hidden="true"
          className={cn('size-3.5 shrink-0', value === 'dislike' && 'fill-current')}
        />
        <span>{t('common.dislike')}</span>
      </Button>
    </div>
  );
}

export function InterestBar({
  targetType,
  targetId,
  albumSnapshot,
  reactionsEnabled = true,
}: {
  targetType: 'album' | 'product';
  targetId: string;
  albumSnapshot?: {
    slug: string;
    title: string;
    description: string;
    coverUrl: string | null;
  };
  reactionsEnabled?: boolean;
}) {
  const { t } = useI18n();
  const [interested, setInterested] = useState(false);
  const [favorite, setFavorite] = useState(false);
  const [interestedCount, setInterestedCount] = useState(0);
  const [favoriteCount, setFavoriteCount] = useState(0);
  const [pendingKind, setPendingKind] = useState<'interests' | 'favorites' | null>(null);
  const albumSlug = albumSnapshot?.slug;
  useEffect(() => {
    let active = true;
    void Promise.all([
      reactionsEnabled
        ? loadSharedInteractionState(targetType, targetId)
        : Promise.resolve(null),
      targetType === 'album' && albumSlug
        ? publicApiGateway
            .getSavedAlbums<{ albums: Array<{ slug: string }> }>()
            .catch(() => ({ albums: [] }))
        : Promise.resolve(null),
    ])
      .then(([state, savedRes]) => {
        if (!active) return;
        const isSavedAlbum = Boolean(
          savedRes?.albums.some((entry) => entry.slug === albumSlug),
        );
        setInterested(state?.interested ?? false);
        // 公开相册以「我的收藏（saved albums）」为单一真源，避免与 reactions 计数分裂
        setFavorite(
          targetType === 'album' && albumSlug
            ? isSavedAlbum
            : Boolean(state?.favorite),
        );
        if (state?.counts) {
          setInterestedCount(state.counts.interested);
          setFavoriteCount(state.counts.favorite);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [albumSlug, reactionsEnabled, targetId, targetType]);

  async function toggle(kind: 'interests' | 'favorites') {
    if (pendingKind !== null) return;
    setPendingKind(kind);
    const next = kind === 'interests' ? !interested : !favorite;
    try {
      if (kind === 'interests') {
        if (!reactionsEnabled) return;
        const result = await publicApiGateway.put<{
          enabled: boolean;
          counts?: PublicInteractionCounts;
        }>(
          publicApiGateway.paths.public.interactionAction('interests', targetType, targetId),
          { interested: next },
        );
        invalidateInteractionStateCache(targetType, targetId);
        if (result.counts) {
          setInterestedCount(result.counts.interested);
          setFavoriteCount(result.counts.favorite);
        }
        setInterested(next);
        showToast(
          next
            ? t('common.interestedActive')
            : t('common.removedInterest'),
        );
      } else {
        if (targetType === 'album' && albumSnapshot) {
          if (next) {
            await publicApiGateway.saveAlbum({
              ...albumSnapshot,
              description: albumSnapshot.description.slice(0, 1000),
            });
          } else {
            await publicApiGateway.unsaveAlbum(albumSnapshot.slug);
          }
          if (reactionsEnabled) {
            const result = await publicApiGateway
              .put<{
                enabled: boolean;
                counts?: PublicInteractionCounts;
              }>(
                publicApiGateway.paths.public.interactionAction(
                  'favorites',
                  'album',
                  targetId,
                ),
                { favorite: next },
              )
              .catch(() => null);
            invalidateInteractionStateCache('album', targetId);
            if (result?.counts) {
              setInterestedCount(result.counts.interested);
              setFavoriteCount(result.counts.favorite);
            }
          }
        } else {
          const result = await publicApiGateway.put<{
            enabled: boolean;
            counts?: PublicInteractionCounts;
          }>(
            publicApiGateway.paths.public.interactionAction(
              'favorites',
              targetType,
              targetId,
            ),
            { favorite: next },
          );
          invalidateInteractionStateCache(targetType, targetId);
          if (result.counts) {
            setInterestedCount(result.counts.interested);
            setFavoriteCount(result.counts.favorite);
          }
          if (targetType === 'product') {
            publicApiGateway.invalidateFavoriteProducts();
          }
        }
        setFavorite(next);
        showToast(
          next
            ? t('common.favoriteActive')
            : t('common.removedFavorite'),
        );
      }
    } catch {
      showToast(t('common.actionFailed'), {
        variant: 'error',
      });
    } finally {
      setPendingKind(null);
    }
  }
  return (
    <div className={styles.reactions}>
      {reactionsEnabled ? (
        <Button
          aria-pressed={interested}
          disabled={pendingKind !== null}
          size="sm"
          type="button"
          variant={interested ? 'default' : 'outline'}
          onClick={() => void toggle('interests')}
        >
          <Heart
            aria-hidden="true"
            className={cn('size-3.5 shrink-0', interested && 'fill-current')}
          />
          <span>
            {interested ? t('common.interestedActive') : t('common.interested')}
          </span>
          {interestedCount > 0 ? (
            <span
              className="ml-0.5 text-[11px] tabular-nums opacity-95"
              data-testid="reaction-interested-count"
            >
              {interestedCount}
            </span>
          ) : null}
        </Button>
      ) : null}
      <Button
        aria-pressed={favorite}
        disabled={pendingKind !== null}
        size="sm"
        type="button"
        variant={favorite ? 'default' : 'outline'}
        onClick={() => void toggle('favorites')}
      >
        <Star
          aria-hidden="true"
          className={cn('size-3.5 shrink-0', favorite && 'fill-current')}
        />
        <span>
          {favorite ? t('common.favoriteActive') : t('common.favorite')}
        </span>
        {reactionsEnabled && favoriteCount > 0 ? (
          <span
            className="ml-0.5 text-[11px] tabular-nums opacity-95"
            data-testid="reaction-favorite-count"
          >
            {favoriteCount}
          </span>
        ) : null}
      </Button>
    </div>
  );
}

export function ImageViewer({
  images,
  index,
  onClose,
  onChange,
  allowDownload,
}: {
  images: Array<{ media: MediaView; caption: string | null }>;
  index: number | null;
  onClose: () => void;
  onChange: (index: number) => void;
  allowDownload: boolean;
}) {
  const { t } = useI18n();
  const dialogRef = useRef<HTMLDivElement>(null);
  const pointerDownPosRef = useRef<{ x: number; y: number } | null>(null);
  const draggedRef = useRef(false);
  useEffect(() => {
    if (index === null) return undefined;
    const activeIndex = index;
    const previousActiveElement =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const root = document.getElementById('root');
    const hadAriaHidden = root?.hasAttribute('aria-hidden') ?? false;
    const hadInert = root?.hasAttribute('inert') ?? false;
    root?.setAttribute('aria-hidden', 'true');
    root?.setAttribute('inert', '');
    const focusable = () =>
      Array.from(
        dialogRef.current?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      );
    focusable()[0]?.focus();
    function handleKey(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose();
      if (event.key === 'ArrowLeft' && images.length > 1)
        onChange((activeIndex - 1 + images.length) % images.length);
      if (event.key === 'ArrowRight' && images.length > 1)
        onChange((activeIndex + 1) % images.length);
      if (event.key === 'Tab') {
        const elements = focusable();
        const first = elements[0];
        const last = elements.at(-1);
        if (!first || !last) return;
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    }
    window.addEventListener('keydown', handleKey);
    return () => {
      window.removeEventListener('keydown', handleKey);
      if (root) {
        if (!hadAriaHidden) root.removeAttribute('aria-hidden');
        if (!hadInert) root.removeAttribute('inert');
      }
      previousActiveElement?.focus();
    };
  }, [images.length, index, onChange, onClose]);

  if (index === null || !images[index]) return null;
  const currentIndex = index;
  const current = images[currentIndex];
  if (!current) return null;
  return createPortal(
    <div
      ref={dialogRef}
      aria-label={t('common.imageViewer')}
      aria-modal="true"
      className={styles.viewer}
      role="dialog"
      onClick={() => {
        if (draggedRef.current) {
          draggedRef.current = false;
          pointerDownPosRef.current = null;
          return;
        }
        pointerDownPosRef.current = null;
        if (current.media.kind === 'image') onClose();
      }}
      onPointerCancel={() => {
        pointerDownPosRef.current = null;
        draggedRef.current = false;
      }}
      onPointerDown={(event) => {
        pointerDownPosRef.current = { x: event.clientX, y: event.clientY };
        draggedRef.current = false;
      }}
      onPointerMove={(event) => {
        const start = pointerDownPosRef.current;
        if (!start || draggedRef.current) return;
        if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 6) {
          draggedRef.current = true;
        }
      }}
    >
      <CloseButton
        label={t('common.closeImageViewer')}
        surface="overlay"
        onClick={(event) => {
          event.stopPropagation();
          onClose();
        }}
      />
      <Button
        aria-label={t('common.previous')}
        disabled={images.length < 2}
        size="sm"
        type="button"
        variant="outline"
        onClick={(event) => {
          event.stopPropagation();
          onChange((currentIndex - 1 + images.length) % images.length);
        }}
      >
        {t('common.previous')}
      </Button>
      <MediaPreview
        media={current.media}
        alt={current.caption ?? current.media.originalName}
        className="max-h-[75dvh] max-w-full select-none object-contain"
        draggable={false}
      />
      <Button
        aria-label={t('common.next')}
        disabled={images.length < 2}
        size="sm"
        type="button"
        variant="outline"
        onClick={(event) => {
          event.stopPropagation();
          onChange((currentIndex + 1) % images.length);
        }}
      >
        {t('common.next')}
      </Button>
      {current.caption ? <p onClick={(event) => event.stopPropagation()}>{current.caption}</p> : null}
      {allowDownload ? (
        <Button asChild size="sm" variant="secondary" onClick={(event) => event.stopPropagation()}>
          <a download href={current.media.urls.original}>
            {t('common.download')}
          </a>
        </Button>
      ) : null}
    </div>,
    document.body,
  );
}

export function Comments({
  targetType,
  targetId,
  nested = false,
}: {
  targetType: 'album' | 'product';
  targetId: string;
  nested?: boolean;
}) {
  const { t } = useI18n();
  const [comments, setComments] = useState<PublicComment[]>([]);
  const {
    pagedItems: pagedComments,
    paginationProps: commentsPaginationProps,
  } = useListPagination(comments, 10);
  const [displayName, setDisplayName] = useState('');
  const [body, setBody] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const commentIdem = usePayloadIdempotencyKey();
  const load = () =>
    void publicApiGateway.get<PublicComment[]>(
      publicApiGateway.paths.public.commentsTarget(targetType, targetId),
    )
      .then(setComments)
      .catch(() => undefined);
  useEffect(load, [targetId, targetType]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    const payload = {
      targetType,
      targetId,
      displayName,
      body,
    };
    try {
      await publicApiGateway.postIdempotent(
        publicApiGateway.paths.public.comments,
        payload,
        commentIdem.getKey(payload),
      );
      commentIdem.reset();
      setBody('');
      showToast(t('common.commentSubmitted'));
    } catch (error) {
      showToast(
        error instanceof Error ? error.message : t('common.commentFailed'),
        { variant: 'error' },
      );
    } finally {
      setSubmitting(false);
    }
  }
  return (
    <section
      className={cn(
        'w-full',
        nested
          ? 'bg-secondary p-4 @xl:p-5'
          : 'border-y border-border bg-card p-4 sm:border @xl:p-5',
      )}
    >
      <details className="group">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-sm font-semibold text-foreground">
          <span>
            {t('common.commentsHeading')}
            {comments.length ? ` (${comments.length})` : ''}
          </span>
          <ChevronDown
            aria-hidden="true"
            className="size-4 shrink-0 text-muted-foreground transition-transform duration-200 group-open:rotate-180"
          />
        </summary>
        {comments.length > 0 ? (
          <>
            <ul className="m-0 mt-3 flex list-none flex-col divide-y divide-border border-y border-border p-0 text-xs text-foreground">
              {pagedComments.map((comment) => (
                <li className="py-2" key={comment.id}>
                  <strong>{comment.displayName}</strong>: {comment.body}
                </li>
              ))}
            </ul>
            <div className="pt-2">
              <PaginationBar {...commentsPaginationProps} />
            </div>
          </>
        ) : null}
        <form className="mt-3 flex flex-col gap-3" onSubmit={submit}>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
            {t('common.name')}
            <Input
              required
              value={displayName}
              onChange={(event) => setDisplayName(event.target.value)}
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
            {t('common.comment')}
            <Textarea
              required
              maxLength={2_000}
              value={body}
              onChange={(event) => setBody(event.target.value)}
            />
          </label>
          <div>
            <Button disabled={submitting} size="sm" type="submit">{t('common.submitComment')}</Button>
          </div>
        </form>
      </details>
    </section>
  );
}

export function ProductOrderForm({
  albumSlug,
  product,
  nested = false,
  selectedVariantId,
  onSelectedVariantChange,
}: {
  albumSlug: string | null;
  product: ProductView;
  nested?: boolean;
  selectedVariantId?: string;
  onSelectedVariantChange?: (variantId: string) => void;
}) {
  const { locale, t } = useI18n();
  const { featureFlags } = useFeatureFlags();
  const stripePaymentEnabled = featureFlags.stripePayment === true;
  const firstAvailableVariant = product.variants.find(
    (variant) =>
      variant.availability !== 'out_of_stock' &&
      variant.availability !== 'contact_for_price',
  );
  const initialSelectedVariant =
    (selectedVariantId
      ? product.variants.find(
          (variant) =>
            variant.id === selectedVariantId &&
            variant.availability !== 'out_of_stock' &&
            variant.availability !== 'contact_for_price',
        )
      : undefined) ?? firstAvailableVariant;
  const [lines, setLines] = useState(() => [
    {
      id: crypto.randomUUID(),
      variantId: initialSelectedVariant?.id ?? '',
      quantity: String(
        Math.max(
          product.minOrderQuantity,
          initialSelectedVariant?.minOrderQuantity ?? 1,
        ),
      ),
    },
  ]);

  useEffect(() => {
    if (!selectedVariantId) return;
    const matched = product.variants.find(
      (variant) =>
        variant.id === selectedVariantId &&
        variant.availability !== 'out_of_stock' &&
        variant.availability !== 'contact_for_price',
    );
    if (!matched) return;
    setLines((current) => {
      const firstLine = current[0];
      if (!firstLine) {
        return [
          {
            id: crypto.randomUUID(),
            variantId: matched.id,
            quantity: String(
              Math.max(
                product.minOrderQuantity,
                matched.minOrderQuantity ?? 1,
              ),
            ),
          },
        ];
      }
      if (firstLine.variantId === matched.id) return current;
      const nextQty = String(
        Math.max(
          product.minOrderQuantity,
          matched.minOrderQuantity ?? 1,
          Number(firstLine.quantity) || 1,
        ),
      );
      const rest = current.slice(1).filter((item) => item.variantId !== matched.id);
      return [{ ...firstLine, variantId: matched.id, quantity: nextQty }, ...rest];
    });
  }, [product.minOrderQuantity, product.variants, selectedVariantId]);
  const idempotencyKey = useRef(crypto.randomUUID());
  const [qrLightboxOpen, setQrLightboxOpen] = useState(false);
  const [contact, setContact] = useState('');
  const [name, setName] = useState('');
  const [couponCode, setCouponCode] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [orderId, setOrderId] = useState<string | null>(null);
  const [orderTotal, setOrderTotal] = useState<{
    amount: number;
    subtotalAmount: number;
    discountAmount: number;
    couponCode: string | null;
    currency: string;
  } | null>(null);
  const [checkoutUrl, setCheckoutUrl] = useState<string | null>(null);
  const [checkoutQr, setCheckoutQr] = useState<string | null>(null);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [checkoutLoading, setCheckoutLoading] = useState(false);

  if (
    product.availability === 'out_of_stock' ||
    product.availability === 'contact_for_price' ||
    (product.variants.length > 0 && !firstAvailableVariant)
  )
    return null;

  async function submitOrder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    setSubmitting(true);
    try {
      const result = await publicApiGateway.post<{
        id: string;
        status: string;
        currency: string;
        subtotalAmount: number;
        discountAmount: number;
        couponCode: string | null;
        totalAmount: number;
      }>(publicApiGateway.paths.public.orders, {
        albumSlug,
        idempotencyKey: idempotencyKey.current,
        name: name.trim() || undefined,
        contact: contact.trim(),
        consent: true,
        couponCode: couponCode.trim() || undefined,
        items: lines.map((line) => ({
          productId: product.id,
          variantId: line.variantId || null,
          quantity: Number(line.quantity),
        })),
      });
      const summaryMsg =
        result.discountAmount > 0
          ? `${t('order.submitted')} · ${t('order.reference')}: ${result.id} · ${t('order.couponSaved')}: ${result.couponCode} · ${formatOrderDiscountFormula(result.subtotalAmount, result.discountAmount, result.totalAmount, result.currency, locale)}`
          : `${t('order.submitted')} · ${t('order.reference')}: ${result.id} · ${t('order.total')}: ${formatMoney(result.totalAmount, result.currency, locale)}`;
      setMessage(summaryMsg);
      showToast(summaryMsg);
      setOrderId(result.id);
      setOrderTotal({
        amount: result.totalAmount,
        subtotalAmount: result.subtotalAmount,
        discountAmount: result.discountAmount,
        couponCode: result.couponCode,
        currency: result.currency,
      });
      setCheckoutUrl(null);
      setCheckoutQr(null);
      setCheckoutError(null);
      setContact('');
      setName('');
      setCouponCode('');
      idempotencyKey.current = crypto.randomUUID();
      setLines([
        {
          id: crypto.randomUUID(),
          variantId: firstAvailableVariant?.id ?? '',
          quantity: String(
            Math.max(
              product.minOrderQuantity,
              firstAvailableVariant?.minOrderQuantity ?? 1,
            ),
          ),
        },
      ]);
      onSelectedVariantChange?.(firstAvailableVariant?.id ?? '');
    } catch (reason) {
      const errMsg =
        reason instanceof Error ? reason.message : t('order.couldNotSubmit');
      setMessage(errMsg);
      showToast(errMsg, { variant: 'error' });
    } finally {
      setSubmitting(false);
    }
  }

  async function startCheckout() {
    if (!orderId || checkoutLoading) return;
    setCheckoutError(null);
    setCheckoutLoading(true);
    try {
      const session = await publicApiGateway.post<{
        url: string;
        expiresAt: string;
      }>(publicApiGateway.paths.public.orderCheckout(orderId));
      setCheckoutUrl(session.url);
      setCheckoutQr(await QRCode.toDataURL(session.url, { margin: 1 }));
    } catch {
      setCheckoutError(t('order.onlineUnavailable'));
    } finally {
      setCheckoutLoading(false);
    }
  }

  function updateLine(
    id: string,
    field: 'variantId' | 'quantity',
    value: string,
  ) {
    if (field === 'variantId' && lines[0]?.id === id) {
      onSelectedVariantChange?.(value);
    }
    setLines((current) =>
      current.map((line) =>
        line.id !== id
          ? line
          : field === 'variantId'
            ? {
                ...line,
                variantId: value,
                quantity: String(
                  Math.max(
                    product.minOrderQuantity,
                    product.variants.find((variant) => variant.id === value)
                      ?.minOrderQuantity ?? 1,
                    Number(line.quantity) || 1,
                  ),
                ),
              }
            : { ...line, quantity: value },
      ),
    );
  }

  const hasVariantRows = product.variants.length > 0 || lines.length > 1;
  const estimatedSubtotal = lines.reduce((sum, line) => {
    const qty = Math.max(0, Number(line.quantity) || 0);
    const variant = product.variants.find((v) => v.id === line.variantId);
    const unit = variant?.priceAmount ?? product.priceAmount;
    return unit === null ? sum : sum + unit * qty;
  }, 0);
  const showEstimatedSubtotal =
    lines.some((line) => {
      const variant = product.variants.find((v) => v.id === line.variantId);
      return (variant?.priceAmount ?? product.priceAmount) !== null;
    }) && estimatedSubtotal > 0;

  return (
    <section
      aria-label={t('order.heading')}
      className={cn(
        'w-full bg-secondary p-4 @xl:p-5',
        !nested && 'border-y border-border sm:border',
      )}
      role="region"
    >
      <div className="mb-3 flex items-baseline justify-between gap-2">
        <h2 className="m-0 text-base font-bold tracking-tight text-foreground">
          {t('order.heading')}
        </h2>
        <span className="text-xs font-medium text-muted-foreground tabular-nums">
          {t('common.moq')} {product.minOrderQuantity}
        </span>
      </div>
      <form
        className="flex flex-col gap-3 [&_fieldset]:-mx-4 [&_fieldset]:my-0 [&_fieldset]:flex [&_fieldset]:flex-col [&_fieldset]:gap-2.5 [&_fieldset]:rounded-none [&_fieldset]:border-x-0 [&_fieldset]:border-y [&_fieldset]:border-border [&_fieldset]:[background:var(--ac-btn-surface)] [&_fieldset]:px-4 [&_fieldset]:py-3 [&_fieldset]:@xl:-mx-5 [&_fieldset]:@xl:px-5 [&_label:not([data-inline-label])]:flex [&_label:not([data-inline-label])]:flex-col [&_label:not([data-inline-label])]:gap-1.5 [&_label:not([data-inline-label])]:text-xs [&_label:not([data-inline-label])]:font-medium [&_label:not([data-inline-label])]:text-muted-foreground"
        onSubmit={submitOrder}
      >
        {lines.map((line) => {
          const quantityField = (
            <label key={hasVariantRows ? undefined : line.id}>
              {t('order.quantity')}
              <Input
                min={
                  product.variants.find(
                    (variant) => variant.id === line.variantId,
                  )?.mixBatchRule
                    ? 1
                    : Math.max(
                        product.minOrderQuantity,
                        product.variants.find(
                          (variant) => variant.id === line.variantId,
                        )?.minOrderQuantity ?? 1,
                      )
                }
                max="1000000"
                required
                step="1"
                type="number"
                value={line.quantity}
                onChange={(event) =>
                  updateLine(line.id, 'quantity', event.currentTarget.value)
                }
              />
            </label>
          );
          if (!hasVariantRows) {
            return quantityField;
          }
          return (
            <fieldset key={line.id}>
              {product.variants.length ? (
                <div className="grid grid-cols-[1fr_5.5rem] gap-2 [&>*]:min-w-0">
                  <label className="min-w-0">
                    {t('order.variant')}
                    <Select
                      className="min-w-0"
                      value={line.variantId}
                      onChange={(event) =>
                        updateLine(line.id, 'variantId', event.currentTarget.value)
                      }
                    >
                      {product.variants.map((variant) => (
                        <option
                          disabled={
                            variant.availability === 'out_of_stock' ||
                            variant.availability === 'contact_for_price' ||
                            lines.some(
                              (other) =>
                                other.id !== line.id &&
                                other.variantId === variant.id,
                            )
                          }
                          key={variant.id}
                          value={variant.id}
                        >
                          {variant.name}
                        </option>
                      ))}
                    </Select>
                  </label>
                  {quantityField}
                </div>
              ) : (
                quantityField
              )}
              {lines.length > 1 ? (
                <Button
                  size="sm"
                  type="button"
                  variant="ghost"
                  onClick={() =>
                    setLines((current) => {
                      const next = current.filter((item) => item.id !== line.id);
                      if (current[0]?.id === line.id) {
                        onSelectedVariantChange?.(next[0]?.variantId ?? '');
                      }
                      return next;
                    })
                  }
                >
                  {t('order.removeVariant')}
                </Button>
              ) : null}
            </fieldset>
          );
        })}
        {product.variants.length > 1 &&
        product.variants.some(
          (variant) =>
            variant.availability !== 'out_of_stock' &&
            variant.availability !== 'contact_for_price' &&
            !lines.some((line) => line.variantId === variant.id),
        ) ? (
          <Button
            size="sm"
            type="button"
            variant="outline"
            onClick={() => {
              const nextVariant = product.variants.find(
                (variant) =>
                  variant.availability !== 'out_of_stock' &&
                  variant.availability !== 'contact_for_price' &&
                  !lines.some((line) => line.variantId === variant.id),
              );
              if (!nextVariant) return;
              setLines((current) => [
                ...current,
                {
                  id: crypto.randomUUID(),
                  variantId: nextVariant.id,
                  quantity: String(
                    Math.max(
                      product.minOrderQuantity,
                      nextVariant.minOrderQuantity ?? 1,
                    ),
                  ),
                },
              ]);
            }}
          >
            {t('order.addVariant')}
          </Button>
        ) : null}
        <div className="grid grid-cols-2 gap-2 [&>*]:min-w-0">
          <label className="min-w-0">
            {t('order.nameOptional')}
            <Input
              autoComplete="name"
              maxLength={120}
              placeholder={t('order.namePlaceholder')}
              value={name}
              onChange={(event) => setName(event.currentTarget.value)}
            />
          </label>
          <label className="min-w-0">
            {t('order.couponOptional')}
            <Input
              autoCapitalize="characters"
              autoCorrect="off"
              maxLength={32}
              placeholder={t('order.couponPlaceholder')}
              spellCheck={false}
              value={couponCode}
              onChange={(event) => setCouponCode(event.currentTarget.value)}
            />
          </label>
        </div>
        <label>
          {t('order.contact')}
          <Input
            autoCapitalize="none"
            autoCorrect="off"
            maxLength={200}
            minLength={3}
            placeholder={t('order.contactPlaceholder')}
            required
            spellCheck={false}
            value={contact}
            onChange={(event) => setContact(event.currentTarget.value)}
          />
        </label>
        <p className="m-0 text-xs text-muted-foreground">
          {t('order.consent')}{' '}
          <Link className="underline text-foreground" to={appPaths.privacy()}>
            {t('store.privacy')}
          </Link>
          {' · '}
          <Link className="underline text-foreground" to={appPaths.terms()}>
            {t('store.terms')}
          </Link>
        </p>
        {showEstimatedSubtotal ? (
          <div className="flex items-center justify-between rounded-[var(--ac-panel-radius)] border border-border bg-muted/40 px-3.5 py-2.5">
            <span className="text-xs font-medium text-muted-foreground">
              {t('order.estimatedSubtotal')}
            </span>
            <strong className="text-base font-bold text-foreground tabular-nums">
              {formatMoney(estimatedSubtotal, product.currency, locale)}
            </strong>
          </div>
        ) : null}
        <p className="m-0 text-xs text-muted-foreground">{t('order.disclaimer')}</p>
        <Button className="w-full" disabled={submitting} size="lg" type="submit">
          {submitting ? t('order.submitting') : t('order.submit')}
        </Button>
      </form>
      {message ? (
        <p
          className="mt-3 rounded-[var(--ac-panel-radius)] border border-border bg-muted/50 px-3 py-2 text-xs font-medium text-foreground"
          role="status"
        >
          {message}
        </p>
      ) : null}
      {orderId ? (
        <section
          aria-busy={checkoutLoading}
          aria-label={t('order.payment')}
          className="-mx-4 mt-4 border-y border-border bg-card p-4 @xl:-mx-5 @xl:px-5"
          role="region"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 className="m-0 text-sm font-semibold">{t('order.payment')}</h3>
              <p className="m-0 mt-1 text-xs text-muted-foreground">
                {t('order.reference')}: <strong className="text-foreground">{orderId}</strong>
              </p>
              {orderTotal ? (
                <div className="mt-1 flex flex-col gap-0.5">
                  {orderTotal.discountAmount > 0 ? (
                    <p className="m-0 text-xs font-medium text-muted-foreground tabular-nums">
                      {orderTotal.couponCode ? `${orderTotal.couponCode}: ` : ''}
                      {formatOrderDiscountFormula(
                        orderTotal.subtotalAmount,
                        orderTotal.discountAmount,
                        orderTotal.amount,
                        orderTotal.currency,
                        locale,
                      )}
                    </p>
                  ) : null}
                  <p className="m-0 text-sm font-semibold tabular-nums">
                    {t('order.total')}:{' '}
                    <strong className="text-foreground">
                      {formatMoney(
                        orderTotal.amount,
                        orderTotal.currency,
                        locale,
                      )}
                    </strong>
                  </p>
                </div>
              ) : null}
            </div>
            <Badge variant="brand">{t('order.submitted')}</Badge>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {stripePaymentEnabled ? (
              <Button
                disabled={checkoutLoading}
                size="sm"
                type="button"
                onClick={() => void startCheckout()}
              >
                {checkoutLoading ? t('common.loading') : t('order.payOnline')}
              </Button>
            ) : null}
            <Button asChild size="sm" variant="outline">
              <Link to={appPaths.orderPay(orderId)}>
                {t('order.paymentStatus')}
              </Link>
            </Button>
          </div>
          {stripePaymentEnabled && checkoutUrl && checkoutQr ? (
            <div className="mt-3 flex flex-col items-center gap-2 rounded-[var(--ac-panel-radius)] border border-border bg-card p-3">
              <Button asChild size="sm">
                <a
                  href={checkoutUrl}
                  rel="noreferrer"
                  target="_blank"
                >
                  {t('order.continuePayment')}
                </a>
              </Button>
              <button
                aria-label={t('order.scanToPay')}
                className="cursor-zoom-in rounded-[var(--ac-panel-radius)] border border-border bg-[var(--ac-qr-surface)] p-1.5"
                data-slot="qr-zoom-trigger"
                type="button"
                onClick={() => setQrLightboxOpen(true)}
              >
                <img
                  alt={t('order.scanToPay')}
                  className="aspect-square size-40 max-h-40 max-w-full object-contain"
                  src={checkoutQr}
                />
              </button>
            </div>
          ) : null}
          {stripePaymentEnabled ? (
            <>
              <ImageLightbox
                alt={t('order.scanToPay')}
                closeLabel={t('common.close')}
                open={qrLightboxOpen}
                src={checkoutQr}
                testId="order-checkout-qr-lightbox"
                title={t('order.scanToPay')}
                onOpenChange={setQrLightboxOpen}
              />
              {checkoutError ? (
                <p className="mt-2 text-xs font-medium text-destructive" role="alert">
                  {checkoutError}
                </p>
              ) : null}
            </>
          ) : null}
        </section>
      ) : null}
    </section>
  );
}

/** 展示店铺 ICP 与公安联网备案号；两项均为空时不输出任何内容。 */
export function LegalFilingNumbers({
  icpFilingNumber,
  policeFilingNumber,
}: {
  icpFilingNumber?: string | null;
  policeFilingNumber?: string | null;
}) {
  const icp = icpFilingNumber?.trim() || null;
  const police = policeFilingNumber?.trim() || null;
  if (!icp && !police) return null;
  return (
    <>
      {icp ? <span data-testid="legal-icp-filing">{icp}</span> : null}
      {police ? <span data-testid="legal-police-filing">{police}</span> : null}
    </>
  );
}
