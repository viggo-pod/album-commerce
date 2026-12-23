import { useEffect, useRef, useState } from "react";
import type { ChangeEvent, FormEvent } from "react";
import { Archive, ChevronDown, Copy, Plus, RotateCcw, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge.js";
import { Button } from "@/components/ui/button.js";
import { Card } from "@/components/ui/card.js";
import { Input } from "@/components/ui/input.js";
import { ProductDateItemFilters } from "@/components/product-date-item-filters.js";
import { SearchInput } from "@/components/search-input.js";
import { Select } from "@/components/ui/select.js";
import {
  FilterCard,
  FilterMorePanel,
  SavedFiltersBar,
  useSavedFilters,
  type SavedFilterEntry,
} from "@/components/filter-card.js";
import { TaxonomySelectWithAdd } from "@/components/select-with-add.js";
import { showToast } from "@/components/ui/toast.js";
import { useConfirm } from "@/components/ui/confirm-dialog.js";
import { Link, useNavigate } from "react-router-dom";
import { PaginationBar } from "@/components/pagination-bar.js";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table.js";
import { adminApiGateway } from "@/lib/admin-api-gateway.js";
import { appPaths } from "@album-commerce/contracts";
import { isValidPriceBatchAdjustment } from "@/lib/input-helpers.js";
import { MobileInlineEmpty } from "@/components/mobile-inline-empty.js";
import { MobileInlineLoading } from "@/components/mobile-inline-loading.js";
import { enumLabel, useI18n } from "@/design-system.js";
import { useDebouncedValue } from "@/state/useDebouncedValue.js";
import { usePayloadIdempotencyKey } from "@/state/useIdempotencyKey.js";
import { usePendingKey } from "@/state/usePendingKey.js";
import { AdminReactionBadges, buildArrivalPublishMessage, type AdminProduct, type ArrivalPublishResponse, type ProductSearchMeta, type AdminProductSearchResult, type AdminTaxonomy, type CatalogImportPreview, type CatalogImportResult, type PriceChangeBatch, type CatalogSyncJob, catalogImportFields, type AdminAlbum } from "./shared.js";

type AdminProductFilterCriteria = {
  query: string;
  itemNumber: string;
  category: string;
  status: string;
  createdFrom: string;
  createdTo: string;
  sort: string;
  direction: string;
};

export function AdminProductsPage() {
  const { t } = useI18n();
  const confirm = useConfirm();
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const hasLoadedRef = useRef(false);
  const [products, setProducts] = useState<AdminProduct[]>([]);
  const [categories, setCategories] = useState<AdminTaxonomy[]>([]);
  const [albums, setAlbums] = useState<AdminAlbum[]>([]);
  const [selectedProductIds, setSelectedProductIds] = useState<string[]>([]);
  const [createName, setCreateName] = useState('');
  const [query, setQuery] = useState('');
  const [itemNumberQuery, setItemNumberQuery] = useState('');
  const [debouncedQuery, flushQuery, queryRevision] = useDebouncedValue(query, 1000);
  const [debouncedItemNumberQuery, flushItemNumberQuery, itemNumberRevision] = useDebouncedValue(itemNumberQuery, 1000);
  const [categoryFilter, setCategoryFilter] = useState('');
  const importIdem = usePayloadIdempotencyKey();
  const [statusFilter, setStatusFilter] = useState('');
  const [createdFrom, setCreatedFrom] = useState('');
  const [createdTo, setCreatedTo] = useState('');
  const [sortFilter, setSortFilter] = useState('createdAt');
  const [directionFilter, setDirectionFilter] = useState('desc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [searchMeta, setSearchMeta] = useState<ProductSearchMeta>({
    page: 1,
    pageSize: 20,
    total: 0,
    hasNext: false,
  });
  const savedFilterStore = useSavedFilters<AdminProductFilterCriteria>({
    legacyStorageKey: 'album-commerce-product-searches',
  });
  const [message, setMessage] = useState<string | null>(null);
  const [importPreview, setImportPreview] =
    useState<CatalogImportPreview | null>(null);
  const [importMapping, setImportMapping] = useState<Record<string, string>>(
    {},
  );
  const [importResult, setImportResult] = useState<CatalogImportResult | null>(
    null,
  );
  const [priceMode, setPriceMode] = useState<'percent' | 'amount'>('percent');
  const [priceValue, setPriceValue] = useState('10');
  const [priceBatch, setPriceBatch] = useState<PriceChangeBatch | null>(null);
  const [syncAlbumId, setSyncAlbumId] = useState('');
  const [syncJob, setSyncJob] = useState<CatalogSyncJob | null>(null);
  const [notifySubscribers, setNotifySubscribers] = useState(true);
  const { pendingKey: pendingActionKey, run: runPendingAction } = usePendingKey();
  const loadSeqRef = useRef(0);
  const loadTaxonomies = () => {
    void Promise.all([
      adminApiGateway.getCategories<AdminTaxonomy[]>(),
      adminApiGateway.getAlbums<AdminAlbum[]>(),
    ])
      .then(([loadedCategories, loadedAlbums]) => {
        setCategories(loadedCategories);
        setAlbums(loadedAlbums);
        setSyncAlbumId((current) =>
          loadedAlbums.some((album) => album.id === current)
            ? current
            : (loadedAlbums[0]?.id ?? ''),
        );
      })
      .catch(() => undefined);
  };
  useEffect(loadTaxonomies, []);

  const load = (signal?: AbortSignal) => {
    const seq = ++loadSeqRef.current;
    // 仅首次加载展示全区占位；搜索与筛选期间保持已有列表，避免闪屏
    if (hasLoadedRef.current) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    const params = new URLSearchParams({
      q: debouncedQuery,
      itemNumber: debouncedItemNumberQuery,
      category: categoryFilter,
      status: statusFilter,
      createdFrom,
      createdTo,
      sort: sortFilter,
      direction: directionFilter,
      page: String(page),
      pageSize: String(pageSize),
    });
    return void adminApiGateway.get<AdminProductSearchResult>(
      `${adminApiGateway.paths.productsSearch}?${params.toString()}`,
      { signal },
    )
      .then((searchResult) => {
        if (signal?.aborted || seq !== loadSeqRef.current) return;
        setProducts(searchResult.items);
        setSearchMeta(searchResult.meta);
        setSelectedProductIds((current) =>
          current.filter((id) =>
            searchResult.items.some((product) => product.id === id),
          ),
        );
      })
      .catch((error: unknown) => {
        if (
          signal?.aborted ||
          (error instanceof DOMException && error.name === 'AbortError') ||
          seq !== loadSeqRef.current
        ) {
          return;
        }
        setMessage(
          error instanceof Error
            ? error.message
            : t('admin.products.loadFailed'),
        );
      })
      .finally(() => {
        if (!signal?.aborted && seq === loadSeqRef.current) {
          hasLoadedRef.current = true;
          setLoading(false);
          setRefreshing(false);
        }
      });
  };
  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [
    debouncedQuery,
    debouncedItemNumberQuery,
    queryRevision,
    itemNumberRevision,
    categoryFilter,
    statusFilter,
    createdFrom,
    createdTo,
    sortFilter,
    directionFilter,
    page,
    pageSize,
  ]);
  function handleOpenCreatePage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = createName.trim();
    if (!trimmed) return;
    setCreateName('');
    navigate(appPaths.adminProductCreate(trimmed));
  }
  function updateSearch(update: () => void): void {
    setSelectedProductIds([]);
    setPage(1);
    update();
  }
  function currentSearch(): AdminProductFilterCriteria {
    return {
      query: query.trim(),
      itemNumber: itemNumberQuery.trim(),
      category: categoryFilter,
      status: statusFilter,
      createdFrom,
      createdTo,
      sort: sortFilter,
      direction: directionFilter,
    };
  }
  function saveSearch(): void {
    const search = currentSearch();
    const categoryName = search.category
      ? categories.find((item) => item.id === search.category)?.name ||
        search.category
      : '';
    const statusName = search.status
      ? enumLabel('publishStatus', search.status)
      : '';
    const dateRange =
      search.createdFrom || search.createdTo
        ? `${search.createdFrom || '...'}~${search.createdTo || '...'}`
        : '';
    const label =
      search.query ||
      search.itemNumber ||
      categoryName ||
      statusName ||
      dateRange ||
      t('catalog.filterLabel');
    savedFilterStore.save(search, label);
    const msg = t('admin.products.savedFilterToast', { label });
    setMessage(msg);
    showToast(msg);
  }
  function applySearch(entry: SavedFilterEntry<AdminProductFilterCriteria>): void {
    const search = savedFilterStore.apply(entry);
    updateSearch(() => {
      setQuery(search.query);
      setItemNumberQuery(search.itemNumber);
      setCategoryFilter(search.category);
      setStatusFilter(search.status);
      setCreatedFrom(search.createdFrom);
      setCreatedTo(search.createdTo);
      setSortFilter(search.sort);
      setDirectionFilter(search.direction);
    });
  }
  function publish(id: string) {
    return runPendingAction(`product-${id}`, async () => {
      try {
        const result = await adminApiGateway.postEnvelope<ArrivalPublishResponse>(
          adminApiGateway.paths.productAction(id, 'publish'),
          {
            notifyMode: notifySubscribers ? 'auto' : 'silent',
          },
        );
        showToast(
          buildArrivalPublishMessage(
            'product',
            t('admin.products.published'),
            result,
            t,
          ),
        );
        load();
      } catch (error) {
        const msg =
          error instanceof Error
            ? error.message
            : t('admin.products.publishFailed');
        setMessage(msg);
        showToast(msg, { variant: 'error' });
      }
    });
  }
  function archive(id: string) {
    return runPendingAction(`product-${id}`, async () => {
      try {
        await adminApiGateway.post(adminApiGateway.paths.productAction(id, 'archive'));
        showToast(t('admin.products.archived'));
        load();
      } catch (error) {
        const msg =
          error instanceof Error
            ? error.message
            : t('admin.products.archiveFailed');
        setMessage(msg);
        showToast(msg, { variant: 'error' });
      }
    });
  }
  async function setSelectedProductStatus(status: 'draft' | 'published') {
    if (!selectedProductIds.length) return;
    if (
      products.some(
        (product) =>
          selectedProductIds.includes(product.id) &&
          product.status === 'archived',
      )
    ) {
      const msg = t('admin.products.restoreFirst');
      setMessage(msg);
      showToast(msg, { variant: 'error' });
      return;
    }
    const confirmed = await confirm({
      description:
        status === 'published'
          ? t('admin.products.confirmBatchPublish', {
              count: selectedProductIds.length,
            })
          : t('admin.products.confirmBatchDraft', {
              count: selectedProductIds.length,
            }),
    });
    if (!confirmed) return;
    try {
      const result = await adminApiGateway.postEnvelope<ArrivalPublishResponse>(
        adminApiGateway.paths.productsBatchStatus,
        {
          productIds: selectedProductIds,
          status,
          ...(status === 'published'
            ? { notifyMode: notifySubscribers ? 'auto' : 'silent' }
            : {}),
        },
      );
      const msg =
        status === 'published'
          ? buildArrivalPublishMessage(
              'product',
              t('admin.products.batchPublished'),
              result,
              t,
            )
          : t('admin.products.batchDrafted');
      setMessage(msg);
      showToast(msg);
      setSelectedProductIds([]);
      load();
    } catch (error) {
      const msg =
        error instanceof Error
          ? error.message
          : t('admin.products.batchUpdateFailed');
      setMessage(msg);
      showToast(msg, { variant: 'error' });
    }
  }
  function restore(id: string) {
    return runPendingAction(`product-${id}`, async () => {
      try {
        await adminApiGateway.post(adminApiGateway.paths.productAction(id, 'restore'));
        showToast(t('admin.products.restored'));
        load();
      } catch (error) {
        const msg =
          error instanceof Error
            ? error.message
            : t('admin.products.restoreFailed');
        setMessage(msg);
        showToast(msg, { variant: 'error' });
      }
    });
  }
  function revertToDraft(id: string) {
    return runPendingAction(`product-${id}`, async () => {
      try {
        await adminApiGateway.post(adminApiGateway.paths.productAction(id, 'draft'));
        showToast(t('admin.products.revertedToDraft'));
        load();
      } catch (error) {
        const msg =
          error instanceof Error
            ? error.message
            : t('admin.products.revertToDraftFailed');
        setMessage(msg);
        showToast(msg, { variant: 'error' });
      }
    });
  }
  function remove(id: string) {
    return runPendingAction(`product-${id}`, async () => {
      if (!(await confirm({ description: t('admin.products.confirmDelete') })))
        return;
      try {
        await adminApiGateway.delete(adminApiGateway.paths.product(id));
        adminApiGateway.invalidateCache(adminApiGateway.paths.products);
        showToast(t('admin.products.deleted'));
        load();
      } catch (error) {
        const msg =
          error instanceof Error
            ? error.message
            : t('admin.products.deleteFailed');
        setMessage(msg);
        showToast(msg, { variant: 'error' });
      }
    });
  }

  function copyProduct(id: string) {
    return runPendingAction(`product-${id}`, async () => {
      try {
        await adminApiGateway.post(adminApiGateway.paths.productAction(id, 'copy'), {});
        const msg = t('admin.products.copiedDraft');
        setMessage(msg);
        showToast(msg);
        load();
      } catch (error) {
        const msg =
          error instanceof Error
            ? error.message
            : t('admin.products.copyFailed');
        setMessage(msg);
        showToast(msg, { variant: 'error' });
      }
    });
  }

  async function previewPriceChange() {
    if (!selectedProductIds.length) return;
    const numericValue = Number(priceValue);
    if (!isValidPriceBatchAdjustment(priceMode, priceValue)) {
      const msg = t('admin.products.pricePreviewFailed');
      setMessage(msg);
      showToast(msg, { variant: 'error' });
      return;
    }
    try {
      const batch = await adminApiGateway.post<PriceChangeBatch>(
        adminApiGateway.paths.priceChangesPreview,
        {
          productIds: selectedProductIds,
          mode: priceMode,
          value: numericValue,
          idempotencyKey: `price-preview-${Date.now()}`,
        },
      );
      setPriceBatch(batch);
      const msg = t('admin.products.pricePreviewCount', {
        count: batch.changes.length,
      });
      setMessage(msg);
      showToast(msg);
    } catch (error) {
      const msg =
        error instanceof Error
          ? error.message
          : t('admin.products.pricePreviewFailed');
      setMessage(msg);
      showToast(msg, { variant: 'error' });
    }
  }

  function applyPriceChange() {
    if (!priceBatch) return;
    return runPendingAction('price-apply', async () => {
      const ok = await confirm({
        description: t('admin.products.confirmApplyPrice', {
          count: priceBatch.changes.length,
        }),
      });
      if (!ok) return;
      try {
        const batch = await adminApiGateway.post<PriceChangeBatch>(
          adminApiGateway.paths.priceChangeApply(priceBatch.id),
        );
        setPriceBatch(batch);
        const msg = t('admin.products.priceApplied');
        setMessage(msg);
        showToast(msg);
        load();
      } catch (error) {
        const msg =
          error instanceof Error
            ? error.message
            : t('admin.products.priceApplyFailed');
        setMessage(msg);
        showToast(msg, { variant: 'error' });
      }
    });
  }

  function rollbackPriceChange() {
    if (!priceBatch) return;
    return runPendingAction('price-rollback', async () => {
      const ok = await confirm({
        description: t('admin.products.confirmRollbackPrice'),
        variant: 'destructive',
      });
      if (!ok) return;
      try {
        const batch = await adminApiGateway.post<PriceChangeBatch>(
          adminApiGateway.paths.priceChangeRollback(priceBatch.id),
        );
        setPriceBatch(batch);
        const msg = t('admin.products.priceRolledBack');
        setMessage(msg);
        showToast(msg);
        load();
      } catch (error) {
        const msg =
          error instanceof Error
            ? error.message
            : t('admin.products.priceRollbackFailed');
        setMessage(msg);
        showToast(msg, { variant: 'error' });
      }
    });
  }

  async function syncProducts() {
    if (!selectedProductIds.length || !syncAlbumId) return;
    try {
      const job = await adminApiGateway.post<CatalogSyncJob>(
        adminApiGateway.paths.catalogSyncJobs,
        {
          productIds: selectedProductIds,
          albumIds: [syncAlbumId],
          idempotencyKey: `catalog-sync-${Date.now()}`,
        },
      );
      setSyncJob(job);
      const msg = t('admin.products.syncQueued');
      setMessage(msg);
      showToast(msg);
    } catch (error) {
      const msg =
        error instanceof Error
          ? error.message
          : t('admin.products.syncFailed');
      setMessage(msg);
      showToast(msg, { variant: 'error' });
    }
  }
  async function previewCatalogImport(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setMessage(null);
    setImportResult(null);
    try {
      const formData = new FormData();
      formData.append('file', file, file.name);
      const preview = await adminApiGateway.postForm<CatalogImportPreview>(
        adminApiGateway.paths.catalogImportsPreview,
        formData,
      );
      setImportPreview(preview);
      setImportMapping(preview.suggestedMapping);
      showToast(t('admin.products.importPreviewReady'));
    } catch (error) {
      const msg =
        error instanceof Error
          ? error.message
          : t('admin.products.importPreviewFailed');
      setMessage(msg);
      showToast(msg, { variant: 'error' });
    }
  }
  function executeCatalogImport() {
    if (!importPreview) return;
    return runPendingAction('import-exec', async () => {
      const payload = {
        importId: importPreview.importId,
        mapping: importMapping,
      };
      try {
        const result = await adminApiGateway.postIdempotent<CatalogImportResult>(
          adminApiGateway.paths.catalogImportsExecute,
          payload,
          importIdem.getKey(payload),
        );
        importIdem.reset();
        setImportResult(result);
        showToast(
          t('admin.products.importedToast', {
            success: result.successCount,
            total: result.rowCount,
          }),
        );
        load();
      } catch (error) {
        const msg =
          error instanceof Error
            ? error.message
            : t('admin.products.importFailed');
        setMessage(msg);
        showToast(msg, { variant: 'error' });
      }
    });
  }
  function retryCatalogImport() {
    if (!importPreview) return;
    return runPendingAction('import-retry', async () => {
      try {
        const result = await adminApiGateway.post<CatalogImportResult>(
          adminApiGateway.paths.catalogImportRetry(importPreview.importId),
          {},
        );
        setImportResult(result);
        showToast(
          t('admin.products.importRetryToast', {
            success: result.successCount,
            total: result.rowCount,
          }),
        );
        load();
      } catch (error) {
        const msg =
          error instanceof Error
            ? error.message
            : t('admin.products.importRetryFailed');
        setMessage(msg);
        showToast(msg, { variant: 'error' });
      }
    });
  }
  const activeFilterCount = [
    categoryFilter,
    statusFilter,
    createdFrom,
    createdTo,
    itemNumberQuery.trim(),
    sortFilter !== 'createdAt' ? sortFilter : '',
    directionFilter !== 'desc' ? directionFilter : '',
  ].filter(Boolean).length;

  return (
    <section className="@container flex flex-col gap-2.5 sm:gap-3.5">
      <FilterCard
        activeFilterCount={activeFilterCount}
        searchSlot={
          <SearchInput
            ariaLabel={t('admin.products.keyword')}
            placeholder={t('admin.products.keyword')}
            value={query}
            onChange={(nextQuery) => updateSearch(() => setQuery(nextQuery))}
            onSearch={() => {
              flushQuery();
              flushItemNumberQuery();
            }}
          />
        }
      >
        <div className="grid grid-cols-[1.2fr_0.8fr] gap-2 [&>*]:min-w-0">
          <TaxonomySelectWithAdd
            addLabel={t('admin.products.createCategory')}
            createdToastMessage={t('admin.products.taxonomySaved')}
            emptyOptionLabel={t('admin.products.allCategories')}
            inputPlaceholder={t('admin.products.newTaxonomyPlaceholder')}
            items={categories}
            kind="category"
            label={t('admin.products.category')}
            value={categoryFilter}
            onCreated={(created) =>
              setCategories((prev) => [...prev, created])
            }
            onValueChange={(nextId) =>
              updateSearch(() => setCategoryFilter(nextId))
            }
          />
          <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-muted-foreground">
            {t('admin.common.status')}
            <Select
              className="min-w-0"
              value={statusFilter}
              onChange={(event) =>
                updateSearch(() => setStatusFilter(event.target.value))
              }
            >
              <option value="">{t('admin.common.all')}</option>
              <option value="draft">{enumLabel('publishStatus', 'draft')}</option>
              <option value="published">{enumLabel('publishStatus', 'published')}</option>
              <option value="archived">{enumLabel('publishStatus', 'archived')}</option>
            </Select>
          </label>
        </div>
        <FilterMorePanel summary={t('admin.products.moreFilters')}>
          <div className="mt-2.5 grid grid-cols-2 gap-2 [&>*]:min-w-0">
            <ProductDateItemFilters
              createdFrom={createdFrom}
              createdFromLabel={t('admin.products.createdFrom')}
              createdTo={createdTo}
              createdToLabel={t('admin.products.createdTo')}
              itemNumber={itemNumberQuery}
              itemNumberLabel={t('admin.productEditor.itemNumber')}
              onCreatedFromChange={(value) => updateSearch(() => setCreatedFrom(value))}
              onCreatedToChange={(value) => updateSearch(() => setCreatedTo(value))}
              onItemNumberChange={(nextQuery) => updateSearch(() => setItemNumberQuery(nextQuery))}
              onItemNumberSearch={() => {
                flushQuery();
                flushItemNumberQuery();
              }}
            />
            <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-muted-foreground">
              {t('admin.products.sort')}
              <Select
                className="min-w-0"
                value={sortFilter}
                onChange={(event) =>
                  updateSearch(() => setSortFilter(event.target.value))
                }
              >
                <option value="createdAt">{t('admin.products.sortCreated')}</option>
                <option value="updatedAt">{t('admin.products.sortUpdated')}</option>
                <option value="name">{t('admin.products.sortName')}</option>
                <option value="itemNumber">{t('admin.productEditor.itemNumber')}</option>
              </Select>
            </label>
            <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-muted-foreground">
              {t('admin.products.direction')}
              <Select
                className="min-w-0"
                value={directionFilter}
                onChange={(event) =>
                  updateSearch(() => setDirectionFilter(event.target.value))
                }
              >
                <option value="desc">{t('admin.products.descending')}</option>
                <option value="asc">{t('admin.products.ascending')}</option>
              </Select>
            </label>
          </div>
          <SavedFiltersBar
            activeId={savedFilterStore.activeId}
            className="mt-2.5"
            formatChipLabel={(label) => t('admin.products.loadFilter', { label })}
            items={savedFilterStore.items}
            removeLabel={t('common.remove')}
            saveLabel={t('admin.products.saveFilter')}
            onApply={applySearch}
            onRemove={savedFilterStore.remove}
            onSave={saveSearch}
          />
        </FilterMorePanel>
      </FilterCard>
      <Card className="p-2.5 sm:p-3.5" id="admin-product-create-form">
        <form
          className="flex flex-row items-end gap-2"
          onSubmit={handleOpenCreatePage}
        >
          <label className="flex min-w-0 flex-1 flex-col gap-1 text-xs font-medium text-muted-foreground">
            {t('admin.products.createTitleLabel')}
            <Input
              maxLength={200}
              placeholder={t('admin.products.createTitlePlaceholder')}
              required
              value={createName}
              onChange={(event) => setCreateName(event.target.value)}
            />
          </label>
          <Button className="shrink-0" type="submit">
            <Plus className="size-3.5" />
            {t('admin.products.addProduct')}
          </Button>
        </form>
      </Card>
      <Card className="p-2.5 sm:p-3">
        <details className="group">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-xs font-semibold text-foreground sm:text-sm">
            <span>{t('admin.products.importTitle')}</span>
            <ChevronDown aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-200 group-open:rotate-180" />
          </summary>
          <section aria-label={t('admin.products.importRegionLabel')} className="mt-3 flex flex-col gap-3 border-t border-border pt-3">
            <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
              {t('admin.products.chooseExcel')}
              <input
                accept=".csv,.xls,.xlsx"
                className="block w-full text-xs text-muted-foreground file:mr-3 file:min-h-9 file:rounded-[var(--ac-btn-radius)] file:border file:[border-color:var(--ac-btn-border)] file:[background:var(--ac-btn-surface)] file:px-3 file:text-xs file:font-medium file:text-foreground"
                type="file"
                onChange={(event) => void previewCatalogImport(event)}
              />
            </label>
            {importPreview ? (
              <>
                <p className="m-0 text-xs font-medium text-muted-foreground">
                  {importPreview.sourceName} ·{' '}
                  {t('admin.products.rowCount', { count: importPreview.rowCount })}
                </p>
                <fieldset className="m-0 grid grid-cols-2 gap-2 rounded-[var(--ac-panel-radius)] border border-border p-3 [&>*]:min-w-0">
                  <legend className="px-1 text-xs font-semibold text-foreground">{t('admin.products.columnMapping')}</legend>
                  {catalogImportFields.map((field) => (
                    <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground" key={field}>
                      {field}
                      <Select
                        value={importMapping[field] ?? ''}
                        onChange={(event) =>
                          setImportMapping((current) => ({
                            ...current,
                            [field]: event.target.value,
                          }))
                        }
                      >
                        <option value="">{t('admin.products.ignore')}</option>
                        {importPreview.columns.map((column) => (
                          <option key={column} value={column}>
                            {column}
                          </option>
                        ))}
                      </Select>
                    </label>
                  ))}
                </fieldset>
                <Table
                  aria-label={t('admin.products.spreadsheetPreview')}
                  wrapperAriaLabel={t('admin.products.spreadsheetPreview')}
                  wrapperRole="region"
                >
                  <TableHeader>
                    <TableRow>
                      {importPreview.columns.map((column) => (
                        <TableHead className="whitespace-nowrap" key={column}>
                          {column}
                        </TableHead>
                      ))}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {importPreview.rows.map((row, index) => (
                      <TableRow key={index}>
                        {importPreview.columns.map((column, colIdx) => (
                          <TableCell
                            className="sm:whitespace-nowrap"
                            dataLabel={column}
                            key={column}
                            primary={colIdx === 0}
                          >
                            {row[column]}
                          </TableCell>
                        ))}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                <div className="flex flex-wrap items-center gap-2">
                  <Button disabled={pendingActionKey === 'import-exec'} size="sm" type="button" onClick={() => void executeCatalogImport()}>
                    {t('admin.products.importBtn')}
                  </Button>
                  {importResult?.status === 'failed' ? (
                    <>
                      <Button
                        disabled={pendingActionKey === 'import-retry'}
                        size="sm"
                        type="button"
                        variant="outline"
                        onClick={() => void retryCatalogImport()}
                      >
                        {t('admin.products.retryFailedRows')}
                      </Button>
                      <Button asChild size="sm" variant="outline">
                        <a href={adminApiGateway.paths.catalogImportErrors(importPreview.importId)}>
                          {t('admin.products.downloadErrors')}
                        </a>
                      </Button>
                    </>
                  ) : null}
                </div>
                {importResult ? (
                  <p className="m-0 rounded-[var(--ac-panel-radius)] border border-border bg-muted/40 px-3 py-2 text-xs text-foreground" role="status">
                    {t('admin.products.importResultSummary', {
                      success: importResult.successCount,
                      total: importResult.rowCount,
                      failed: importResult.failedCount,
                    })}
                  </p>
                ) : null}
              </>
            ) : null}
          </section>
        </details>
      </Card>
      {message ? (
        <p className="m-0 rounded-[var(--ac-panel-radius)] border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs font-medium text-destructive" role="alert">
          {message}
        </p>
      ) : null}
      <Card className="p-2.5 sm:p-3">
        <details className="group">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-xs font-semibold text-foreground sm:text-sm">
            <span>{t('admin.products.priceAndSyncTitle')}</span>
            <ChevronDown aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-200 group-open:rotate-180" />
          </summary>
          <div className="mt-3 flex flex-col gap-3 border-t border-border pt-3">
            <div className="grid grid-cols-2 gap-2.5 [&>*]:min-w-0">
              <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-muted-foreground">
                {t('admin.products.priceAdjustment')}
                <Select
                  className="min-w-0"
                  value={priceMode}
                  onChange={(event) =>
                    setPriceMode(event.target.value as typeof priceMode)
                  }
                >
                  <option value="percent">{t('admin.products.percent')}</option>
                  <option value="amount">
                    {t('admin.products.fixedMinorAmount')}
                  </option>
                </Select>
              </label>
              <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-muted-foreground">
                {t('admin.products.adjustmentValue')}
                <Input
                  className="min-w-0"
                  max={priceMode === 'percent' ? '1000' : '1000000000'}
                  min={priceMode === 'percent' ? '-100' : '-1000000000'}
                  required
                  step={priceMode === 'percent' ? 'any' : '1'}
                  type="number"
                  value={priceValue}
                  onChange={(event) => setPriceValue(event.target.value)}
                />
              </label>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={!selectedProductIds.length}
                size="sm"
                type="button"
                variant="outline"
                onClick={() => void previewPriceChange()}
              >
                {t('admin.products.previewPriceChange')}
              </Button>
              {priceBatch?.status === 'preview' ? (
                <Button disabled={pendingActionKey === 'price-apply'} size="sm" type="button" onClick={() => void applyPriceChange()}>
                  {t('admin.products.applyPrices')}
                </Button>
              ) : null}
              {priceBatch?.status === 'applied' ? (
                <Button disabled={pendingActionKey === 'price-rollback'} size="sm" type="button" variant="outline" onClick={() => void rollbackPriceChange()}>
                  {t('admin.products.rollbackPrices')}
                </Button>
              ) : null}
            </div>
            {priceBatch ? (
              <p className="m-0 rounded-[var(--ac-panel-radius)] border border-border bg-muted/40 px-3 py-2 text-xs text-foreground" role="status">
                {t('admin.products.priceBatchStatus', {
                  status: priceBatch.status,
                  count: priceBatch.changes.length,
                })}
              </p>
            ) : null}
            <div className="flex flex-wrap items-end gap-2">
              <label className="flex min-w-0 flex-1 flex-col gap-1 text-xs font-medium text-muted-foreground">
                {t('admin.products.syncToAlbum')}
                <Select
                  disabled={albums.length === 0}
                  value={syncAlbumId}
                  onChange={(event) => setSyncAlbumId(event.target.value)}
                >
                  {albums.map((album) => (
                    <option key={album.id} value={album.id}>
                      {album.title}
                    </option>
                  ))}
                </Select>
              </label>
              <Button
                disabled={!selectedProductIds.length || !syncAlbumId}
                size="sm"
                type="button"
                variant="outline"
                onClick={() => void syncProducts()}
              >
                {t('admin.products.syncBtn')}
              </Button>
            </div>
            {syncJob ? (
              <p className="m-0 rounded-[var(--ac-panel-radius)] border border-border bg-muted/40 px-3 py-2 text-xs text-foreground" role="status">
                {t('admin.products.syncProgressLabel')} {syncJob.status} · {syncJob.completedCount}/
                {syncJob.totalCount}
              </p>
            ) : null}
          </div>
        </details>
      </Card>
      <p className="m-0 text-xs font-medium text-muted-foreground" role="status">
        {t('admin.products.resultsCount', {
          total: searchMeta.total,
          page: searchMeta.page,
        })}
      </p>
      {products.length ? (
        <Card className="productSelection flex flex-wrap items-center gap-2 p-3">
          <label className="flex items-center gap-2 text-xs font-medium text-foreground">
            <input
              aria-label={t('admin.products.selectPageAria')}
              checked={
                products.length > 0 &&
                products.every((product) =>
                  selectedProductIds.includes(product.id),
                )
              }
              className="size-4 shrink-0 accent-primary"
              type="checkbox"
              onChange={(event) => {
                const checked = event.currentTarget.checked;
                setSelectedProductIds((current) => {
                  const pageIds = products.map((product) => product.id);
                  return checked
                    ? [...new Set([...current, ...pageIds])]
                    : current.filter((id) => !pageIds.includes(id));
                });
              }}
            />
            {t('admin.products.selectAllPageCount', { count: products.length })}
          </label>
          <p className="m-0 text-xs text-muted-foreground">
            {t('admin.products.selectedCount', { count: selectedProductIds.length })}
          </p>
          {selectedProductIds.length ? (
            <Button
              size="sm"
              type="button"
              variant="ghost"
              onClick={() => setSelectedProductIds([])}
            >
              {t('admin.products.clearSelectionCount', {
                count: selectedProductIds.length,
              })}
            </Button>
          ) : null}
          <Button
            disabled={
              !selectedProductIds.length ||
              products.some(
                (product) =>
                  selectedProductIds.includes(product.id) &&
                  product.status === 'archived',
              )
            }
            size="sm"
            type="button"
            variant="default"
            onClick={() => void setSelectedProductStatus('published')}
          >
            {t('admin.products.publishSelected')}
          </Button>
          <Button
            disabled={
              !selectedProductIds.length ||
              products.some(
                (product) =>
                  selectedProductIds.includes(product.id) &&
                  product.status === 'archived',
              )
            }
            size="sm"
            type="button"
            variant="outline"
            onClick={() => void setSelectedProductStatus('draft')}
          >
            {t('admin.products.unpublishSelected')}
          </Button>
          <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <input
              checked={notifySubscribers}
              type="checkbox"
              onChange={(event) => setNotifySubscribers(event.currentTarget.checked)}
            />
            {t('admin.products.notifySubscribers')}
          </label>
        </Card>
      ) : null}
      {loading ? (
        <MobileInlineLoading label={t('admin.products.loading')} />
      ) : products.length ? (
        <ul
          aria-busy={refreshing}
          className={`m-0 flex list-none flex-col divide-y divide-border border-y border-border bg-card p-0 transition-opacity sm:border ${
            refreshing ? 'opacity-70' : ''
          }`}
        >
          {products.map((product) => (
            <li
              className="flex flex-col gap-1.5 p-2 sm:gap-2 sm:p-3"
              key={product.id}
            >
              <div className="flex items-center gap-2.5">
                <input
                  aria-label={t('admin.products.selectItemAria', {
                    name: product.name,
                  })}
                  checked={selectedProductIds.includes(product.id)}
                  className="size-4 shrink-0 accent-primary"
                  type="checkbox"
                  onChange={() =>
                    setSelectedProductIds((current) =>
                      current.includes(product.id)
                        ? current.filter((id) => id !== product.id)
                        : [...current, product.id],
                    )
                  }
                />
                <Link
                  className="flex min-w-0 flex-1 items-center justify-between gap-2 py-0.5 text-foreground no-underline"
                  to={appPaths.adminProductEdit(product.id)}
                >
                  <span className="min-w-0 truncate text-sm font-medium">
                    {product.name}
                  </span>
                  <span className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
                    {(product.categories ?? []).map((category) => (
                      <Badge
                        key={category.id}
                        className="shrink-0"
                        data-slot="product-category-badge"
                        variant="outline"
                      >
                        {category.name}
                      </Badge>
                    ))}
                    <Badge
                      className="shrink-0"
                      variant={
                        product.status === 'published'
                          ? 'brand'
                          : product.status === 'draft'
                            ? 'secondary'
                            : 'outline'
                      }
                    >
                      {enumLabel('publishStatus', product.status)}
                    </Badge>
                  </span>
                </Link>
              </div>
              {product.itemNumber ? (
                <span className="inline-block w-fit rounded-md bg-muted px-2 py-0.5 font-mono text-xs text-muted-foreground">
                  {product.itemNumber}
                </span>
              ) : null}
              <AdminReactionBadges counts={product.reactionCounts} />
              <div
                aria-label={t('admin.products.actionsFor', { name: product.name })}
                className="flex flex-wrap gap-1.5 border-t border-border/60 pt-2"
                role="group"
              >
                <Button
                  disabled={pendingActionKey === `product-${product.id}`}
                  size="sm"
                  type="button"
                  variant="outline"
                  onClick={() => void copyProduct(product.id)}
                >
                  <Copy className="size-3.5" />
                  {t('admin.products.copyBtn')}
                </Button>
                {product.status === 'draft' ? (
                  <Button
                    disabled={pendingActionKey === `product-${product.id}`}
                    size="sm"
                    type="button"
                    onClick={() => void publish(product.id)}
                  >
                    {t('admin.products.publishBtn')}
                  </Button>
                ) : null}
                {product.status !== 'draft' ? (
                  <Button
                    disabled={pendingActionKey === `product-${product.id}`}
                    size="sm"
                    type="button"
                    variant="outline"
                    onClick={() => void revertToDraft(product.id)}
                  >
                    <RotateCcw className="size-3.5" />
                    {t('admin.products.toDraftBtn')}
                  </Button>
                ) : null}
                {product.status === 'archived' ? (
                  <Button
                    disabled={pendingActionKey === `product-${product.id}`}
                    size="sm"
                    type="button"
                    variant="outline"
                    onClick={() => void restore(product.id)}
                  >
                    <RotateCcw className="size-3.5" />
                    {t('admin.products.restoreBtn')}
                  </Button>
                ) : (
                  <Button
                    disabled={pendingActionKey === `product-${product.id}`}
                    size="sm"
                    type="button"
                    variant="ghost"
                    onClick={() => void archive(product.id)}
                  >
                    <Archive className="size-3.5" />
                    {t('admin.products.archiveBtn')}
                  </Button>
                )}
                <Button
                  disabled={pendingActionKey === `product-${product.id}`}
                  size="sm"
                  type="button"
                  variant="ghost"
                  onClick={() => void remove(product.id)}
                >
                  <Trash2 className="size-3.5" />
                  {t('admin.common.delete')}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <MobileInlineEmpty
          title={t('admin.products.empty')}
        />
      )}
      <PaginationBar
        page={searchMeta.page}
        totalPages={Math.max(1, Math.ceil(searchMeta.total / Math.max(1, searchMeta.pageSize)))}
        totalItems={searchMeta.total}
        pageSize={pageSize}
        pageSizeOptions={[10, 20, 50]}
        onPageChange={(nextPage) => {
          setSelectedProductIds([]);
          setPage(nextPage);
        }}
        onPageSizeChange={(nextSize) => {
          setSelectedProductIds([]);
          setPageSize(nextSize);
          setPage(1);
        }}
      />
    </section>
  );
}
export default AdminProductsPage;
