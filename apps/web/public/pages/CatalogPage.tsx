import { useEffect, useRef, useState } from "react";
import { Camera, LayoutGrid, List, Table2 } from "lucide-react";
import {
  FilterCard,
  SavedFiltersBar,
  useSavedFilters,
  type SavedFilterEntry,
} from "@/components/filter-card.js";
import { PaginationBar } from "@/components/pagination-bar.js";
import { Badge } from "@/components/ui/badge.js";
import { Button } from "@/components/ui/button.js";
import { Card } from "@/components/ui/card.js";
import { ProductDateItemFilters } from "@/components/product-date-item-filters.js";
import { SearchInput } from "@/components/search-input.js";
import { Select } from "@/components/ui/select.js";
import { Skeleton } from "@/components/ui/skeleton.js";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { publicApiGateway } from "@/lib/public-api-gateway.js";
import { formatMoney } from "@/lib/locale-format.js";
import { useFeatureFlags, useI18n } from "@/design-system.js";
import { useDebouncedValue } from "@/state/useDebouncedValue.js";
import styles from "../features/public.module.css";
import { type ProductView, type PublicImageSearchItem, type PublicProductSearchResult, type ProductDisplayMode, ProductResults, StoreSocialCard, normalizeUuidParam, useTrackNewArrivalClick } from "./shared.js";

type CatalogFilterCriteria = {
  query: string;
  itemNumber: string;
  category: string;
  createdFrom: string;
  createdTo: string;
  sort: string;
  direction: string;
};

export function PublicProductSearchPage() {
  const { featureFlags } = useFeatureFlags();
  const { locale, t } = useI18n();
  const [products, setProducts] = useState<ProductView[]>([]);
  const [categories, setCategories] = useState<
    Array<{
      id: string;
      name: string;
      slug: string;
      imageUrl: string | null;
    }>
  >([]);
  const [query, setQuery] = useState(
    () => new URLSearchParams(window.location.search).get('q') ?? '',
  );
  const [itemNumber, setItemNumber] = useState('');
  const [debouncedQuery, flushQuery, queryRevision] = useDebouncedValue(query, 1000);
  const [debouncedItemNumber, flushItemNumber, itemNumberRevision] = useDebouncedValue(itemNumber, 1000);
  const [category, setCategory] = useState(
    () =>
      new URLSearchParams(window.location.search).get('c') ??
      new URLSearchParams(window.location.search).get('category') ??
      '',
  );
  const [createdFrom, setCreatedFrom] = useState('');
  const [createdTo, setCreatedTo] = useState('');
  const [sort, setSort] = useState('createdAt');
  const [direction, setDirection] = useState('desc');
  const [newArrivalsOnly, setNewArrivalsOnly] = useState(false);
  const [displayMode, setDisplayMode] =
    useState<ProductDisplayMode>('storefront');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [meta, setMeta] = useState<PublicProductSearchResult['meta']>({
    page: 1,
    pageSize: 20,
    total: 0,
    hasNext: false,
  });
  const savedFilterStore = useSavedFilters<CatalogFilterCriteria>({
    legacyStorageKey: 'album-commerce-public-searches',
  });
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const hasLoadedRef = useRef(false);
  const [imageSearchItems, setImageSearchItems] = useState<
    PublicImageSearchItem[] | null
  >(null);
  const [imageSearchError, setImageSearchError] = useState<string | null>(null);
  const [imageSearchLoading, setImageSearchLoading] = useState(false);
  const imageSearchInputRef = useRef<HTMLInputElement>(null);
  const imageSearchSeqRef = useRef(0);
  const [searchParams, setSearchParams] = useSearchParams();
  const searchParamsKey = searchParams.toString();
  const arrivalCampaignId = normalizeUuidParam(searchParams.get('newArrivals'));
  const location = useLocation();
  const navigate = useNavigate();

  const isImageSearchMode =
    searchParams.get('m') === 'img' || searchParams.get('mode') === 'img';

  useEffect(() => {
    const nextQ = searchParams.get('q') ?? '';
    const nextCat =
      searchParams.get('c') ?? searchParams.get('category') ?? '';
    setQuery(nextQ);
    setCategory(nextCat);
  }, [searchParams, searchParamsKey]);

  // 承接从首页「以图搜款」直接选图跳转过来的 File，进入目录页后立刻后台执行相似度检索
  useEffect(() => {
    const pendingFile = (location.state as { imageSearchFile?: unknown } | null)
      ?.imageSearchFile;
    if (!(pendingFile instanceof File)) return;
    navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
    void searchByImage(pendingFile);
  }, [location.pathname, location.search, location.state, navigate]);

  const prevFilterKeyRef = useRef('');

  useEffect(() => {
    const controller = new AbortController();
    void publicApiGateway
      .getCategories<
        Array<{
          id: string;
          name: string;
          slug: string;
          imageUrl: string | null;
        }>
      >({ signal: controller.signal })
      .then((result) => {
        if (!controller.signal.aborted) setCategories(result);
      })
      .catch((reason: unknown) => {
        if (
          controller.signal.aborted ||
          (reason instanceof DOMException && reason.name === 'AbortError')
        ) {
          return;
        }
        setCategories([]);
      });
    return () => {
      controller.abort();
    };
  }, [locale]);

  // 当买家通过聚合上新推送进入目录时，单会话同批次去重上报一次回流点击指标
  useTrackNewArrivalClick({
    campaignId: arrivalCampaignId,
    targetType: 'store',
    enabled: featureFlags.analytics,
  });

  useEffect(() => {
    const filterKey = JSON.stringify([
      debouncedQuery,
      debouncedItemNumber,
      category,
      createdFrom,
      createdTo,
      sort,
      direction,
      arrivalCampaignId,
      newArrivalsOnly,
    ]);
    // 筛选条件变更时同步归位第一页，避免先按旧页码请求再触发第二次 page=1 请求
    if (prevFilterKeyRef.current && prevFilterKeyRef.current !== filterKey && page !== 1) {
      prevFilterKeyRef.current = filterKey;
      setPage(1);
      return undefined;
    }
    prevFilterKeyRef.current = filterKey;

    const params = new URLSearchParams({
      q: debouncedQuery,
      itemNumber: debouncedItemNumber,
      category,
      createdFrom,
      createdTo,
      sort,
      direction,
      page: String(page),
      pageSize: String(pageSize),
    });
    if (arrivalCampaignId) {
      params.set('arrivalCampaignId', arrivalCampaignId);
    }
    if (newArrivalsOnly) {
      params.set('newArrivalsOnly', 'true');
    }
    const controller = new AbortController();
    // 仅首次加载展示骨架屏；后续搜索/筛选保留当前结果并做轻量状态过渡，避免闪屏
    if (hasLoadedRef.current) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setError(null);
    void publicApiGateway
      .get<PublicProductSearchResult>(
        `${publicApiGateway.paths.public.products}?${params.toString()}`,
        { signal: controller.signal },
      )
      .then((result) => {
        if (controller.signal.aborted) return;
        hasLoadedRef.current = true;
        setProducts(result.items);
        setMeta(result.meta);
        setError(null);
        setLoading(false);
        setRefreshing(false);
      })
      .catch((reason: unknown) => {
        if (
          controller.signal.aborted ||
          (reason instanceof DOMException && reason.name === 'AbortError')
        ) {
          return;
        }
        hasLoadedRef.current = true;
        setError(
          reason instanceof Error
            ? reason.message
            : 'Product search unavailable',
        );
        setLoading(false);
        setRefreshing(false);
      });
    return () => {
      controller.abort();
    };
  }, [
    debouncedQuery,
    debouncedItemNumber,
    queryRevision,
    itemNumberRevision,
    category,
    createdFrom,
    createdTo,
    sort,
    direction,
    arrivalCampaignId,
    newArrivalsOnly,
    locale,
    page,
    pageSize,
  ]);

  useEffect(() => {
    const hasSearchFilter = Boolean(
      debouncedQuery.trim() ||
      debouncedItemNumber.trim() ||
      category.trim() ||
      createdFrom ||
      createdTo,
    );
    if (!featureFlags.analytics || !hasSearchFilter) return;
    const timer = window.setTimeout(() => {
      void publicApiGateway.post(
        publicApiGateway.paths.public.events,
        { eventType: 'search', targetType: 'store' },
      ).catch(() => undefined);
    }, 700);
    return () => window.clearTimeout(timer);
  }, [
    debouncedQuery,
    debouncedItemNumber,
    queryRevision,
    itemNumberRevision,
    category,
    createdFrom,
    createdTo,
    featureFlags.analytics,
  ]);

  function saveSearch(): void {
    const search: CatalogFilterCriteria = {
      query: query.trim(),
      itemNumber: itemNumber.trim(),
      category: category.trim(),
      createdFrom,
      createdTo,
      sort,
      direction,
    };
    const baseLabel =
      search.query ||
      search.itemNumber ||
      search.category ||
      (search.createdFrom || search.createdTo
        ? `${search.createdFrom || '...'}~${search.createdTo || '...'}`
        : t('catalog.filterLabel'));
    savedFilterStore.save(search, baseLabel);
  }

  function applySearch(entry: SavedFilterEntry<CatalogFilterCriteria>): void {
    const search = savedFilterStore.apply(entry);
    setQuery(search.query);
    setItemNumber(search.itemNumber);
    setCategory(search.category);
    setCreatedFrom(search.createdFrom);
    setCreatedTo(search.createdTo);
    setSort(search.sort);
    setDirection(search.direction);
  }

  async function searchByImage(file: File): Promise<void> {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setImageSearchError(t('catalog.imageSearchInvalidType'));
      setImageSearchItems(null);
      return;
    }
    const seq = ++imageSearchSeqRef.current;
    setImageSearchLoading(true);
    setImageSearchError(null);
    const formData = new FormData();
    formData.append('image', file, file.name);
    try {
      const result = await publicApiGateway.postForm<{ items: PublicImageSearchItem[] }>(
        publicApiGateway.paths.public.imageSearch,
        formData,
        { method: 'POST' },
      );
      if (seq !== imageSearchSeqRef.current) return;
      setImageSearchItems(result.items);
    } catch (reason) {
      if (seq !== imageSearchSeqRef.current) return;
      setImageSearchItems(null);
      setImageSearchError(
        reason instanceof Error
          ? reason.message
          : t('catalog.imageSearchFailed'),
      );
    } finally {
      if (seq === imageSearchSeqRef.current) {
        setImageSearchLoading(false);
      }
    }
  }

  function resetImageSearch(): void {
    imageSearchSeqRef.current += 1;
    setImageSearchLoading(false);
    setImageSearchItems(null);
    setImageSearchError(null);
    if (imageSearchInputRef.current) imageSearchInputRef.current.value = '';
  }

  const modes: Record<ProductDisplayMode, string> = {
    table: t('catalog.excel'),
    gallery: t('catalog.gallery'),
    storefront: t('catalog.storefront'),
    threeColumn: t('catalog.storefrontThree'),
    singleImageList: t('catalog.singleImageList'),
    largeImage: t('catalog.largeImage'),
    feed: t('catalog.feed'),
    multiImageList: t('catalog.multiImageList'),
  };

  const catalogDisplayCycle: readonly ProductDisplayMode[] = [
    'storefront',
    'singleImageList',
    'table',
  ];
  const currentCycleIndex = catalogDisplayCycle.indexOf(displayMode);
  const nextDisplayMode =
    catalogDisplayCycle[(currentCycleIndex + 1) % catalogDisplayCycle.length] ?? 'storefront';

  function renderDisplayModeIcon(mode: ProductDisplayMode) {
    if (mode === 'table') return <Table2 className="size-4" strokeWidth={1.9} />;
    if (mode === 'singleImageList') return <List className="size-4" strokeWidth={1.9} />;
    return <LayoutGrid className="size-4" strokeWidth={1.9} />;
  }

  return (
    <main className={`${styles.page} @container`}>
      {/* 紧凑搜款头部：搜索框 + 以图搜款 + 右侧三态展示模式 logo 按钮 */}
      <header className="mb-2.5 flex flex-col gap-1.5">
        <div className="flex items-center gap-1.5">
          <SearchInput
            ariaLabel={t('catalog.keyword')}
            className="min-w-0 flex-1"
            placeholder={t('catalog.keyword')}
            value={query}
            onChange={setQuery}
            onSearch={() => {
              if (isImageSearchMode || imageSearchItems || imageSearchError) {
                resetImageSearch();
              }
              flushQuery();
              flushItemNumber();
            }}
          />
          {/* 将「以图搜款」入口统一合并在搜款栏右侧，点击直接调起选图并在后台执行图片相似度检索 */}
          <label
            aria-label={t('catalog.imageSearchChoose')}
            className={
              isImageSearchMode
                ? 'inline-flex h-9 shrink-0 cursor-pointer items-center gap-1 rounded-[var(--ac-btn-radius)] border border-ring bg-secondary px-2 text-xs font-semibold text-foreground [box-shadow:var(--ac-btn-shadow)] transition-colors focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2'
                : 'inline-flex h-9 shrink-0 cursor-pointer items-center gap-1 rounded-[var(--ac-btn-radius)] border border-[var(--ac-btn-border)] bg-[var(--ac-btn-surface)] px-2 text-xs font-medium text-foreground [box-shadow:var(--ac-btn-shadow)] transition-colors focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2'
            }
            data-testid="image-search-upload-cta"
            title={t('catalog.imageSearchChoose')}
          >
            <Camera className="size-3.5 text-muted-foreground" />
            <span className="whitespace-nowrap">{t('catalog.imageSearchChoose')}</span>
            <input
              ref={imageSearchInputRef}
              aria-label={t('catalog.imageSearchChoose')}
              className="sr-only"
              type="file"
              accept="image/jpeg,image/png,image/webp"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (file) void searchByImage(file);
              }}
            />
          </label>
          <button
            aria-label={t('catalog.displayModeAriaLabel', {
              label: t('catalog.display'),
              mode: modes[displayMode],
            })}
            className="inline-flex size-9 shrink-0 items-center justify-center rounded-[var(--ac-btn-radius)] border border-[var(--ac-btn-border)] bg-[var(--ac-btn-surface)] text-foreground [box-shadow:var(--ac-btn-shadow)] transition-colors"
            data-display-mode={displayMode}
            data-slot="button"
            data-testid="catalog-display-toggle"
            title={t('catalog.displayModeAriaLabel', {
              label: t('catalog.display'),
              mode: modes[displayMode],
            })}
            type="button"
            onClick={() => setDisplayMode(nextDisplayMode)}
          >
            {renderDisplayModeIcon(displayMode)}
          </button>
        </div>

        {imageSearchLoading || imageSearchError || imageSearchItems ? (
          <section
            aria-labelledby="image-search-heading"
            className="rounded-[var(--ac-panel-radius)] border border-dashed border-border bg-muted/35 p-3.5"
          >
            <div className="flex items-center justify-between gap-2">
              <h2
                className="m-0 flex items-center gap-1.5 text-xs font-semibold text-foreground"
                id="image-search-heading"
              >
                <Camera className="size-3.5" />
                {t('catalog.imageSearchTitle')}
              </h2>
              {imageSearchItems ? (
                <Button size="sm" type="button" variant="outline" onClick={resetImageSearch}>
                  {t('catalog.imageSearchReset')}
                </Button>
              ) : null}
            </div>
            {imageSearchLoading ? (
              <p className="mt-2.5 text-xs font-medium text-muted-foreground" role="status">
                {t('catalog.imageSearchLoading')}
              </p>
            ) : null}
            {imageSearchError ? (
              <p className="mt-2.5 text-xs font-medium text-destructive" role="alert">
                {imageSearchError}
              </p>
            ) : null}
            {imageSearchItems ? (
              <div className="mt-3 flex flex-col gap-2.5 border-t border-border pt-2.5">
                <p className="m-0 text-xs font-medium text-foreground" role="status">
                  {t('catalog.imageSearchResults', {
                    count: imageSearchItems.length,
                  })}
                </p>
                {imageSearchItems.length ? (
                  <div className="grid grid-cols-2 divide-x divide-y divide-border border border-border bg-card @xl:grid-cols-3 @3xl:grid-cols-4">
                    {imageSearchItems.map((item) => (
                      <Link
                        className="block p-2.5 text-foreground no-underline transition-colors"
                        key={item.product.id}
                        to={`/products/${item.product.slug}`}
                      >
                        <div className="relative aspect-square overflow-hidden rounded-[var(--ac-panel-radius)] bg-muted">
                          <img
                            alt={item.product.name}
                            className="size-full object-cover"
                            loading="lazy"
                            sizes="(max-width: 640px) 50vw, 240px"
                            src={item.image.thumbnailUrl}
                            srcSet={`${item.image.thumbnailUrl} 480w, ${item.image.mediumUrl} 1600w`}
                          />
                          <span className="absolute top-1.5 right-1.5 rounded-[var(--ac-panel-radius)] bg-[var(--ac-dark-pill-bg)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--ac-dark-pill-fg)] tabular-nums">
                            {Math.round(item.similarity * 100)}%
                          </span>
                        </div>
                        <h3 className="m-0 mt-2 line-clamp-1 text-xs font-semibold">
                          {item.product.name}
                        </h3>
                        {item.product.summary ? (
                          <p className="m-0 mt-0.5 line-clamp-1 text-[11px] text-muted-foreground">
                            {item.product.summary}
                          </p>
                        ) : null}
                        <span className="mt-1 block text-xs font-semibold tabular-nums">
                          {item.product.priceAmount === null
                            ? t('common.contactForPrice')
                            : formatMoney(
                                item.product.priceAmount,
                                item.product.currency,
                                locale,
                              )}
                        </span>
                      </Link>
                    ))}
                  </div>
                ) : (
                  <p className="rounded-[var(--ac-panel-radius)] bg-card p-4 text-center text-xs text-muted-foreground">
                    {t('catalog.imageSearchNoMatches')}
                  </p>
                )}
              </div>
            ) : null}
          </section>
        ) : null}
      </header>
      <StoreSocialCard />
      {arrivalCampaignId ? (
        <Card className="mb-3.5 flex flex-wrap items-center justify-between gap-2 border-primary/30 bg-primary/5 px-3.5 py-2.5">
          <div className="flex items-center gap-2">
            <Badge variant="brand">{t('catalog.newBadge')}</Badge>
            <span className="text-xs font-semibold text-foreground">
              {t('catalog.newArrivalsBanner')}
            </span>
          </div>
          <Button
            size="sm"
            type="button"
            variant="outline"
            onClick={() => {
              const next = new URLSearchParams(searchParams);
              next.delete('newArrivals');
              setSearchParams(next, { replace: true });
            }}
          >
            {t('catalog.clearNewArrivals')}
          </Button>
        </Card>
      ) : null}
      <nav
        aria-label={t('catalog.category')}
        className="mb-2.5 flex items-center gap-1.5 overflow-x-auto pb-0.5"
      >
        <Button
          aria-pressed={!category && !newArrivalsOnly}
          className="shrink-0"
          size="sm"
          type="button"
          variant={!category && !newArrivalsOnly ? 'default' : 'outline'}
          onClick={() => {
            setCategory('');
            const nextParams = new URLSearchParams(searchParams);
            nextParams.delete('c');
            nextParams.delete('category');
            if (newArrivalsOnly) {
              setNewArrivalsOnly(false);
              setSort('createdAt');
              nextParams.delete('newArrivals');
            }
            setSearchParams(nextParams, { replace: true });
          }}
        >
          {t('catalog.allCategories')}
        </Button>
        <Button
          aria-pressed={newArrivalsOnly}
          className="shrink-0"
          size="sm"
          type="button"
          variant={newArrivalsOnly ? 'default' : 'outline'}
          onClick={() => {
            const next = !newArrivalsOnly;
            setNewArrivalsOnly(next);
            if (next) {
              setSort('publicPublishedAt');
              setDirection('desc');
            } else {
              setSort('createdAt');
            }
          }}
        >
          {t('catalog.newArrivalsFilter')}
        </Button>
        {categories.map((item) => {
          const active = category === item.slug;
          return (
            <Button
              aria-pressed={active}
              className="shrink-0"
              key={item.id}
              size="sm"
              type="button"
              variant={active ? 'default' : 'outline'}
              onClick={() => {
                setCategory(item.slug);
                const nextParams = new URLSearchParams(searchParams);
                nextParams.set('c', item.slug);
                nextParams.delete('category');
                setSearchParams(nextParams, { replace: true });
              }}
            >
              {item.imageUrl ? (
                <span className="aspect-square size-4 shrink-0 overflow-hidden rounded-[var(--ac-panel-radius)] bg-muted">
                  <img
                    alt=""
                    className="size-full object-cover"
                    loading="lazy"
                    src={item.imageUrl}
                  />
                </span>
              ) : null}
              <span>{item.name}</span>
            </Button>
          );
        })}
      </nav>
      <FilterCard
        className="mb-2.5"
        summary={t('catalog.moreFilters')}
        variant="collapsible"
      >
        <div className="mt-3 flex flex-wrap gap-1.5 border-t border-border pt-3">
          {(
            [
              {
                label: t('common.today'),
                daysBack: 0,
              },
              {
                label: t('common.yesterday'),
                daysBack: 1,
              },
              {
                label: t('common.thisMonth'),
                daysBack: 30,
              },
            ] as const
          ).map((preset) => (
            <Button
              key={preset.label}
              size="sm"
              type="button"
              variant="secondary"
              onClick={() => {
                const now = new Date();
                const start = new Date(now);
                start.setDate(now.getDate() - preset.daysBack);
                const end = preset.daysBack === 1 ? start : now;
                setCreatedFrom(start.toISOString().slice(0, 10));
                setCreatedTo(end.toISOString().slice(0, 10));
                setPage(1);
              }}
            >
              {preset.label}
            </Button>
          ))}
          <Button
            size="sm"
            type="button"
            variant="outline"
            onClick={() => {
              setQuery('');
              setItemNumber('');
              setCategory('');
              setCreatedFrom('');
              setCreatedTo('');
              setNewArrivalsOnly(false);
              setSort('createdAt');
              setDirection('desc');
              setPage(1);
              savedFilterStore.clearActive();
              setSearchParams(new URLSearchParams(), { replace: true });
            }}
          >
            {t('common.reset')}
          </Button>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2.5 @3xl:grid-cols-3">
          <ProductDateItemFilters
            createdFrom={createdFrom}
            createdFromLabel={t('catalog.createdFrom')}
            createdTo={createdTo}
            createdToLabel={t('catalog.createdTo')}
            itemNumber={itemNumber}
            itemNumberLabel={t('common.itemNumber')}
            onCreatedFromChange={setCreatedFrom}
            onCreatedToChange={setCreatedTo}
            onItemNumberChange={setItemNumber}
            onItemNumberSearch={() => flushItemNumber()}
          />
          <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-muted-foreground">
            {t('catalog.sort')}
            <Select
              className="min-w-0"
              value={sort}
              onChange={(event) => setSort(event.target.value)}
            >
              <option value="createdAt">{t('catalog.createdDate')}</option>
              <option value="publicPublishedAt">{t('catalog.publicPublishedDate')}</option>
              <option value="name">{t('catalog.name')}</option>
              <option value="itemNumber">{t('common.itemNumber')}</option>
            </Select>
          </label>
          <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-muted-foreground">
            {t('catalog.direction')}
            <Select
              className="min-w-0"
              value={direction}
              onChange={(event) => setDirection(event.target.value)}
            >
              <option value="desc">{t('catalog.descending')}</option>
              <option value="asc">{t('catalog.ascending')}</option>
            </Select>
          </label>
          <SavedFiltersBar
            activeId={savedFilterStore.activeId}
            className="col-span-full items-end"
            formatChipLabel={(label) => t('catalog.loadFilter', { label })}
            items={savedFilterStore.items}
            removeLabel={t('common.remove')}
            saveLabel={t('catalog.saveFilter')}
            onApply={applySearch}
            onRemove={savedFilterStore.remove}
            onSave={saveSearch}
          />
        </div>
      </FilterCard>
      {loading ? (
        <section
          aria-busy="true"
          aria-label={t('common.loadingProduct')}
          className={`mt-4 grid gap-3 ${
            displayMode === 'singleImageList'
              ? 'grid-cols-1'
              : displayMode === 'threeColumn'
                ? 'grid-cols-3'
                : 'grid-cols-2 @xl:grid-cols-3 @3xl:grid-cols-4'
          }`}
          role="status"
        >
          {Array.from({ length: displayMode === 'threeColumn' ? 6 : 4 }, (_, index) => (
            <Card aria-hidden="true" className="overflow-hidden" key={index}>
              <Skeleton className="aspect-square w-full rounded-none" />
              <div className="flex flex-col gap-2 p-3">
                <Skeleton className="h-4 w-3/4" />
                <Skeleton className="h-3.5 w-1/2" />
              </div>
            </Card>
          ))}
        </section>
      ) : error ? (
        <Card className="mt-4 border-destructive/30 p-4 text-sm text-destructive" role="alert">
          {error}
        </Card>
      ) : (
        <div aria-busy={refreshing} className={refreshing ? 'opacity-70 transition-opacity' : 'transition-opacity'}>
          <p className="mt-4 mb-3 text-xs font-medium text-muted-foreground" role="status">
            {t('catalog.results', {
              count: meta.total,
              page: meta.page,
            })}
          </p>
          {products.length ? (
            <ProductResults products={products} mode={displayMode} />
          ) : (
            <Card className="p-8 text-center text-sm text-muted-foreground" role="status">
              {t('catalog.noMatches')}
            </Card>
          )}
        </div>
      )}
      <PaginationBar
        className="mt-4"
        page={meta.page}
        totalPages={Math.max(1, Math.ceil(meta.total / Math.max(1, meta.pageSize)))}
        totalItems={meta.total}
        pageSize={pageSize}
        pageSizeOptions={[10, 20, 50]}
        onPageChange={setPage}
        onPageSizeChange={(nextSize) => {
          setPageSize(nextSize);
          setPage(1);
        }}
      />
    </main>
  );
}
export default PublicProductSearchPage;
