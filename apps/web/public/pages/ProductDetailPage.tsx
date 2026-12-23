import { useEffect, useState } from "react";
import { Images } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { Separator } from "@/components/ui/separator.js";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { publicApiGateway } from "@/lib/public-api-gateway.js";
import { PaginationBar, useListPagination } from "@/components/pagination-bar.js";
import { useFeatureFlags, useI18n } from "@/design-system.js";
import styles from "../features/public.module.css";
import { type ProductView, normalizeUuidParam, ProductMediaGallery, PublicMobileLoadingState, ProductInformation, ErrorState, usePublicSeoAlternates, useTrackNewArrivalClick, PageShareButton, ContactButton, ReactionBar, InterestBar, ImageViewer, Comments, ProductOrderForm } from "./shared.js";

export function PublicProductPage() {
  const { slug = '' } = useParams();
  const [searchParams] = useSearchParams();
  const arrivalCampaignId = normalizeUuidParam(searchParams.get('arrivalCampaign'));
  const { locale, t } = useI18n();
  const { featureFlags } = useFeatureFlags();
  const [product, setProduct] = useState<ProductView | null>(null);
  const [selectedVariantId, setSelectedVariantId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const {
    pagedItems: pagedRelatedAlbums,
    paginationProps: relatedAlbumsPaginationProps,
  } = useListPagination(product?.relatedAlbums ?? [], 10);
  usePublicSeoAlternates(Boolean(product), locale);
  useEffect(() => {
    let active = true;
    setProduct(null);
    setSelectedVariantId('');
    setError(null);
    setViewerIndex(null);
    void publicApiGateway
      .get<ProductView>(
        publicApiGateway.paths.public.product(slug),
      )
      .then((value) => {
        if (!active) return;
        setProduct(value);
        const firstOrderableVariant = value.variants.find(
          (variant) =>
            variant.availability !== 'out_of_stock' &&
            variant.availability !== 'contact_for_price',
        );
        setSelectedVariantId(firstOrderableVariant?.id ?? '');
        if (featureFlags.analytics) {
          void publicApiGateway
            .post(publicApiGateway.paths.public.events, {
              eventType: 'product_view',
              targetType: 'product',
              targetId: value.id,
            }).catch(() => undefined);
        }
      })
      .catch((reason) => {
        if (!active) return;
        setError(
          reason instanceof Error
            ? reason.message
            : t('store.productNotFound'),
        );
      });
    return () => {
      active = false;
    };
  }, [featureFlags.analytics, locale, slug, t]);

  useTrackNewArrivalClick({
    campaignId: arrivalCampaignId,
    targetType: 'product',
    targetId: product?.id,
    // 路由切换首帧 product 仍可能是上一商品，需确认 slug 一致后再上报点击归因
    enabled:
      featureFlags.analytics && Boolean(product?.id && product.slug === slug),
  });
  if (error) return <ErrorState message={error} />;
  if (!product)
    return (
      <main className={styles.page}>
        <PublicMobileLoadingState label={t('common.loadingProduct')} variant="product" />
      </main>
    );
  const images = product.media.filter((media) => media.kind === 'image');
  const imageIndexById = new Map(
    images.map((image, index) => [image.id, index]),
  );
  return (
    <main className={`${styles.page} @container`}>
      <article className="flex flex-col gap-5 @3xl:grid @3xl:grid-cols-12 @3xl:items-start @3xl:gap-8">
        <div className="px-3 @3xl:col-span-6 @3xl:pr-0">
          <ProductMediaGallery
            key={product.id}
            media={product.media}
            productName={product.name}
            onOpenImage={(mediaId) =>
              setViewerIndex(imageIndexById.get(mediaId) ?? 0)
            }
          />
        </div>
        <div className="flex flex-col divide-y divide-border border-y border-border bg-card @3xl:col-span-6 sm:border">
          <section className="p-3 @xl:p-4">
            <h1 className="m-0 mb-2 text-base font-semibold tracking-tight text-foreground sm:text-lg @xl:text-xl">
              {product.name}
            </h1>
            <ProductInformation
              product={product}
              selectedVariantId={selectedVariantId}
              onSelectVariant={setSelectedVariantId}
            />
            <Separator className="my-4" />
            <div className="flex flex-wrap items-center gap-2">
              <PageShareButton
                analyticsEnabled={featureFlags.analytics}
                coverUrl={images[0]?.urls.medium ?? images[0]?.urls.original ?? null}
                targetId={product.id}
                targetKey={product.slug}
                targetType="product"
                title={product.name}
              />
              {featureFlags.reactions ? (
                <>
                  <ReactionBar targetType="product" targetId={product.id} />
                  <InterestBar targetType="product" targetId={product.id} />
                </>
              ) : null}
            </div>
          </section>

          <ProductOrderForm
            key={product.id}
            albumSlug={searchParams.get('album')}
            nested
            product={product}
            selectedVariantId={selectedVariantId}
            onSelectedVariantChange={setSelectedVariantId}
          />

          {product.relatedAlbums.length ? (
            <section className="p-4 sm:p-5">
              <h2 className="m-0 mb-2.5 text-sm font-semibold text-foreground">
                {t('common.relatedAlbums')}
              </h2>
              <div className="flex flex-wrap gap-2">
                {pagedRelatedAlbums.map((album) => (
                  <Button asChild key={album.id} size="sm" variant="outline">
                    <Link to={`/albums/${album.slug}`}>
                      <Images className="size-3.5" />
                      {album.title}
                    </Link>
                  </Button>
                ))}
              </div>
              <div className="pt-2">
                <PaginationBar {...relatedAlbumsPaginationProps} />
              </div>
            </section>
          ) : null}

          {featureFlags.comments ? (
            <Comments nested targetType="product" targetId={product.id} />
          ) : null}

          <ContactButton nested targetType="product" targetId={product.id} />
        </div>
        <ImageViewer
          allowDownload={false}
          images={images.map((image) => ({
            media: image,
            caption: null,
          }))}
          index={viewerIndex}
          onChange={setViewerIndex}
          onClose={() => setViewerIndex(null)}
        />
      </article>
    </main>
  );
}
export default PublicProductPage;
