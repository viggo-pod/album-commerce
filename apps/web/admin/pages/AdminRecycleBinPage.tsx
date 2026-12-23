import { useCallback, useEffect, useMemo, useState } from "react";
import {
  FileImage,
  FolderOpen,
  Images,
  Info,
  MessageSquare,
  Package,
  RotateCcw,
  Trash2,
  Video,
} from "lucide-react";
import { Badge } from "@/components/ui/badge.js";
import { Button } from "@/components/ui/button.js";
import { Card } from "@/components/ui/card.js";
import { FilterCard } from "@/components/filter-card.js";
import { SearchInput } from "@/components/search-input.js";
import { Select } from "@/components/ui/select.js";
import { showToast } from "@/components/ui/toast.js";
import { useConfirm } from "@/components/ui/confirm-dialog.js";
import { MobileInlineEmpty } from "@/components/mobile-inline-empty.js";
import { MobileInlineLoading } from "@/components/mobile-inline-loading.js";
import { PaginationBar, useListPagination } from "@/components/pagination-bar.js";
import { enumLabel, useI18n } from "@/design-system.js";
import { adminApiGateway } from "@/lib/admin-api-gateway.js";
import { formatDateTime, formatMoney } from "@/lib/locale-format.js";
import { useDebouncedValue } from "@/state/useDebouncedValue.js";
import { formatRecycleBytes, type AdminRecycleBinItem } from "./shared.js";

const RECYCLE_RESOURCE_META = {
  album: {
    typeKey: 'media.recycleTypeAlbum',
    sourceKey: 'media.recycleSourceAlbum',
    badgeVariant: 'brand' as const,
  },
  product: {
    typeKey: 'media.recycleTypeProduct',
    sourceKey: 'media.recycleSourceProduct',
    badgeVariant: 'secondary' as const,
  },
  lead: {
    typeKey: 'media.recycleTypeLead',
    sourceKey: 'media.recycleSourceLead',
    badgeVariant: 'outline' as const,
  },
  media: {
    typeKey: 'media.recycleTypeMedia',
    sourceKey: 'media.recycleSourceMedia',
    badgeVariant: 'outline' as const,
  },
} as const;

export function AdminRecycleBinPage() {
  const { t, locale } = useI18n();
  const confirm = useConfirm();
  const [loading, setLoading] = useState(true);
  const [items, setItems] = useState<AdminRecycleBinItem[]>([]);
  const [query, setQuery] = useState('');
  const [debouncedQuery, flushQuery, queryRevision] = useDebouncedValue(query, 300);
  const [typeFilter, setTypeFilter] = useState<'all' | 'album' | 'product' | 'media' | 'lead'>('all');
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const data = await adminApiGateway.get<AdminRecycleBinItem[]>(
        `${adminApiGateway.paths.storageRecycleBin}?status=trashed`,
        { signal },
      );
      if (!signal?.aborted) {
        setItems(data);
      }
    } catch (error) {
      if (!signal?.aborted) {
        showToast(
          error instanceof Error ? error.message : t('media.recycleLoadFailed'),
          { variant: 'error' },
        );
      }
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
      }
    }
  }, [t]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const filteredItems = useMemo(() => {
    const normalizedQ = debouncedQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (typeFilter !== 'all' && item.resourceType !== typeFilter) {
        return false;
      }
      if (!normalizedQ) return true;
      const matchName = (item.displayName || '').toLowerCase().includes(normalizedQ);
      const matchActor = (item.deletedByName || '').toLowerCase().includes(normalizedQ);
      const matchSource = (item.sourceDetail || '').toLowerCase().includes(normalizedQ);
      return matchName || matchActor || matchSource;
    });
  }, [debouncedQuery, items, typeFilter]);

  const {
    pagedItems,
    setPage,
    paginationProps,
  } = useListPagination(filteredItems, 20);

  useEffect(() => {
    setPage(1);
  }, [debouncedQuery, queryRevision, setPage, typeFilter]);

  async function handleAction(item: AdminRecycleBinItem, action: 'restore' | 'purge') {
    if (action === 'purge') {
      const ok = await confirm({
        title: t('media.purge'),
        description: t('media.recycleConfirmPurge', { name: item.displayName || item.resourceId }),
        confirmLabel: t('media.purge'),
        variant: 'destructive',
      });
      if (!ok) return;
    }

    setBusyId(item.id);
    try {
      await adminApiGateway.post(
        adminApiGateway.paths.storageRecycleAction(item.id, action),
      );
      adminApiGateway.invalidateCache(adminApiGateway.paths.storageUsage);
      if (item.resourceType === 'album') {
        adminApiGateway.invalidateCache(adminApiGateway.paths.albums);
      } else if (item.resourceType === 'media') {
        adminApiGateway.invalidateCache(adminApiGateway.paths.media);
      } else if (item.resourceType === 'product') {
        adminApiGateway.invalidateCache(adminApiGateway.paths.products);
      } else if (item.resourceType === 'lead') {
        adminApiGateway.invalidateCache(adminApiGateway.paths.leads);
      }
      await load();
      showToast(
        action === 'restore' ? t('media.restoredToast') : t('media.purgedToast'),
      );
    } catch (error) {
      showToast(
        error instanceof Error ? error.message : t('common.saveFailed'),
        { variant: 'error' },
      );
    } finally {
      setBusyId(null);
    }
  }

  function renderResourceIcon(item: AdminRecycleBinItem) {
    if (item.resourceType === 'album') {
      return <Images className="size-5 text-primary" />;
    }
    if (item.resourceType === 'product') {
      return <Package className="size-5 text-accent-foreground" />;
    }
    if (item.resourceType === 'lead') {
      return <MessageSquare className="size-5 text-foreground/80" />;
    }
    if (item.details?.kind === 'video') {
      return <Video className="size-5 text-muted-foreground" />;
    }
    return <FileImage className="size-5 text-muted-foreground" />;
  }

  function getResourceMeta(type: string) {
    return (
      RECYCLE_RESOURCE_META[type as keyof typeof RECYCLE_RESOURCE_META] ??
      RECYCLE_RESOURCE_META.media
    );
  }

  return (
    <section className="@container flex flex-col gap-4">
      {/* 顶部提示横幅 */}
      <Card className="flex items-start gap-2.5 border-primary/20 bg-primary/5 p-3 sm:p-3.5">
        <Info className="mt-0.5 size-4 shrink-0 text-primary" />
        <div className="flex flex-col gap-0.5 text-xs text-foreground/80">
          <strong className="font-semibold text-foreground">
            {t('media.recycleBin')}
          </strong>
          <p className="m-0 text-muted-foreground">
            {t('media.recycleBinDesc')}
          </p>
        </div>
      </Card>

      {/* 搜索与类型筛选卡片 */}
      <FilterCard
        activeFilterCount={typeFilter !== 'all' ? 1 : 0}
        searchSlot={
          <SearchInput
            ariaLabel={t('admin.common.search')}
            placeholder={t('media.recycleSearchPlaceholder')}
            value={query}
            onChange={setQuery}
            onSearch={flushQuery}
          />
        }
      >
        <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
          <span>{t('media.recycleTypeFilterLabel')}</span>
          <Select
            value={typeFilter}
            onChange={(e) =>
              setTypeFilter(e.target.value as 'all' | 'album' | 'product' | 'media' | 'lead')
            }
          >
            <option value="all">{t('media.recycleAllTypes')}</option>
            <option value="album">{t('media.recycleTypeAlbum')}</option>
            <option value="product">{t('media.recycleTypeProduct')}</option>
            <option value="media">{t('media.recycleTypeMedia')}</option>
            <option value="lead">{t('media.recycleTypeLead')}</option>
          </Select>
        </label>
      </FilterCard>

      {/* 加载中状态 */}
      {loading ? (
        <MobileInlineLoading
          label={t('common.loading')}
          variant="list"
        />
      ) : null}

      {/* 回收站资源列表 */}
      {!loading && filteredItems.length === 0 ? (
        <MobileInlineEmpty title={t('media.recycleEmpty')} />
      ) : null}

      {!loading && filteredItems.length > 0 ? (
        <ul className="m-0 flex list-none flex-col divide-y divide-border border-y border-border bg-card p-0 sm:rounded-lg sm:border">
          {pagedItems.map((item) => (
            <li
              className="flex flex-col gap-2.5 p-3 transition-colors hover:bg-muted/20 sm:p-3.5"
              key={item.id}
            >
              <div className="flex items-start justify-between gap-3">
                {/* 左侧封面 / 图标 */}
                <div className="relative flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border bg-muted/40 sm:size-16">
                  {item.coverMediaId ? (
                    <img
                      alt={item.displayName || item.resourceId}
                      className="size-full object-cover"
                      loading="lazy"
                      src={adminApiGateway.paths.mediaPreview(item.coverMediaId, 'thumbnail')}
                      onError={(e) => {
                        e.currentTarget.style.display = 'none';
                      }}
                    />
                  ) : null}
                  <div className="absolute inset-0 -z-10 flex items-center justify-center">
                    {renderResourceIcon(item)}
                  </div>
                </div>

                {/* 中间信息区 */}
                <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <strong className="truncate text-sm font-semibold text-foreground">
                      {item.displayName || item.resourceId}
                    </strong>
                    <Badge variant={getResourceMeta(item.resourceType).badgeVariant}>
                      {t(getResourceMeta(item.resourceType).typeKey)}
                    </Badge>
                    {item.details?.originalStatus ? (
                      <span className="text-[11px] text-muted-foreground">
                        {t('media.recycleOriginalStatus', {
                          status: enumLabel(
                            item.resourceType === 'lead' ? 'leadStatus' : 'publishStatus',
                            item.details.originalStatus,
                          ),
                        })}
                      </span>
                    ) : null}
                  </div>

                  {/* 来源与特定信息展示 */}
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                    <span className="inline-flex items-center gap-1 font-medium text-foreground/80">
                      <FolderOpen className="size-3.5" />
                      {t('media.recycleSourcePrefix', {
                        source: t(getResourceMeta(item.resourceType).sourceKey),
                      })}
                    </span>

                    {/* 相册特有信息 */}
                    {item.resourceType === 'album' && item.details?.itemCount !== null && item.details?.itemCount !== undefined ? (
                      <span>
                        {t('media.recycleItemCount', { count: item.details.itemCount })}
                      </span>
                    ) : null}

                    {/* 商品特有信息 */}
                    {item.resourceType === 'product' && item.details?.priceAmount !== null && item.details?.priceAmount !== undefined ? (
                      <span className="font-semibold text-foreground">
                        {formatMoney(item.details.priceAmount, item.details.currency || 'CNY', locale)}
                      </span>
                    ) : null}

                    {/* 询价特有信息 */}
                    {item.resourceType === 'lead' && item.details?.targetTitle ? (
                      <span>
                        {t('media.recycleLeadTarget', {
                          targetType:
                            item.details.targetType === 'product'
                              ? t('media.recycleTypeProduct')
                              : t('media.recycleTypeAlbum'),
                          title: item.details.targetTitle,
                        })}
                      </span>
                    ) : null}

                    {/* 素材特有信息 */}
                    {item.resourceType === 'media' ? (
                      <>
                        {item.details?.byteSize ? (
                          <span>{formatRecycleBytes(item.details.byteSize)}</span>
                        ) : null}
                        {item.details?.folderName ? (
                          <span>
                            {t('media.recycleFolder', { name: item.details.folderName })}
                          </span>
                        ) : (
                          <span>{t('media.recycleUnfiled')}</span>
                        )}
                      </>
                    ) : null}

                    {/* 操作人 */}
                    {item.deletedByName ? (
                      <span>
                        {t('media.recycleDeletedBy', { actor: item.deletedByName })}
                      </span>
                    ) : null}
                  </div>

                  {/* 时间信息 */}
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground/80">
                    <span>
                      {t('media.recycleDeletedAt', {
                        time: formatDateTime(item.deletedAt, locale),
                      })}
                    </span>
                    <span>
                      {t('media.recyclePurgeAt', {
                        time: formatDateTime(item.purgeAt, locale),
                      })}
                    </span>
                  </div>
                  {item.recoverable === false ? (
                    <p className="m-0 text-[11px] font-medium text-destructive">
                      {t('media.recycleUnrecoverable')}
                    </p>
                  ) : null}
                </div>

                {/* 右侧操作按钮 */}
                <div className="flex shrink-0 flex-col gap-1.5 sm:flex-row sm:items-center">
                  <Button
                    disabled={busyId === item.id || item.recoverable === false}
                    size="sm"
                    type="button"
                    variant="outline"
                    onClick={() => void handleAction(item, 'restore')}
                  >
                    <RotateCcw className="size-3.5" />
                    <span>{t('media.restore')}</span>
                  </Button>
                  <Button
                    disabled={busyId === item.id}
                    size="sm"
                    type="button"
                    variant="destructive"
                    onClick={() => void handleAction(item, 'purge')}
                  >
                    <Trash2 className="size-3.5" />
                    <span>{t('media.purge')}</span>
                  </Button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      ) : null}

      {!loading && filteredItems.length > 0 ? (
        <PaginationBar {...paginationProps} />
      ) : null}
    </section>
  );
}

export default AdminRecycleBinPage;
