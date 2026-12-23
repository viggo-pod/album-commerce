import { RotateCcw, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { APP_ROUTES } from '@album-commerce/contracts';
import { Badge } from '@/components/ui/badge.js';
import { Button } from '@/components/ui/button.js';
import { Card } from '@/components/ui/card.js';
import { showToast } from '@/components/ui/toast.js';
import { useConfirm } from '@/components/ui/confirm-dialog.js';
import { PaginationBar, useListPagination } from '@/components/pagination-bar.js';
import { useI18n } from '@/design-system.js';
import { adminApiGateway } from '@/lib/admin-api-gateway.js';
import { formatRecycleBytes, type AdminRecycleBinItem } from '../pages/shared.js';

const RESOURCE_TYPE_LABEL_KEYS = {
  album: 'media.recycleTypeAlbum',
  product: 'media.recycleTypeProduct',
  lead: 'media.recycleTypeLead',
  media: 'media.recycleTypeMedia',
} as const;

interface StorageUsageResponse {
  entitlement: {
    storageQuotaBytes: number;
  };
  usage: {
    usedBytes: number;
    reservedBytes: number;
    mediaCount: number;
  };
  warning: boolean;
  overQuota: boolean;
}

/** 存储用量与回收站管理卡片：展示已用配额、支持恢复或彻底清理软删除资源。 */
export function StorageRecycleBinCard({
  onRestored,
}: {
  onRestored?: () => void;
}) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const [usage, setUsage] = useState<StorageUsageResponse | null>(null);
  const [items, setItems] = useState<AdminRecycleBinItem[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const {
    pagedItems,
    paginationProps: binPaginationProps,
  } = useListPagination(items, 10);

  const load = useCallback(async (signal?: AbortSignal) => {
    const [usageRes, binRes] = await Promise.all([
      adminApiGateway.cachedGet<StorageUsageResponse>(
        adminApiGateway.paths.storageUsage,
        5_000,
        { signal },
      ),
      adminApiGateway.get<AdminRecycleBinItem[]>(
        `${adminApiGateway.paths.storageRecycleBin}?status=trashed`,
        { signal },
      ),
    ]);
    if (signal?.aborted) return;
    setUsage(usageRes);
    setItems(binRes);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal).catch(() => undefined);
    return () => controller.abort();
  }, [load]);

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
      adminApiGateway.invalidateCache(adminApiGateway.paths.albums);
      adminApiGateway.invalidateCache(adminApiGateway.paths.media);
      adminApiGateway.invalidateCache(adminApiGateway.paths.products);
      adminApiGateway.invalidateCache(adminApiGateway.paths.leads);
      await load();
      if (action === 'restore') {
        onRestored?.();
        showToast(t('media.restoredToast'));
      } else {
        showToast(t('media.purgedToast'));
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : t('common.saveFailed'), {
        variant: 'error',
      });
    } finally {
      setBusyId(null);
    }
  }

  return (
    <Card className="flex flex-col gap-3 p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="m-0 text-sm font-semibold text-foreground">
            {t('media.storageUsage')} &amp; {t('media.recycleBin')}
          </h2>
          <Link
            className="text-xs font-medium text-primary hover:underline"
            to={APP_ROUTES.adminRecycleBin}
          >
            {t('media.recycleOpenPage')} &rarr;
          </Link>
        </div>
        {usage ? (
          <Badge variant={usage.overQuota ? 'destructive' : 'secondary'}>
            {t('media.storageQuotaSummary', {
              used: `${formatRecycleBytes(usage.usage.usedBytes)} / ${formatRecycleBytes(usage.entitlement.storageQuotaBytes)}`,
              count: String(usage.usage.mediaCount),
            })}
          </Badge>
        ) : null}
      </div>

      {items.length === 0 ? (
        <p className="m-0 text-xs text-muted-foreground">
          {t('media.recycleEmpty')}
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col divide-y divide-border p-0">
          {pagedItems.map((item) => (
            <li
              className="flex flex-wrap items-center justify-between gap-2 py-2"
              key={item.id}
            >
              <div className="flex min-w-0 flex-1 items-center gap-2">
                {item.coverMediaId ? (
                  <img
                    alt={item.displayName}
                    className="size-8 shrink-0 rounded object-cover"
                    src={adminApiGateway.paths.mediaPreview(item.coverMediaId, 'thumbnail')}
                    onError={(e) => {
                      e.currentTarget.style.display = 'none';
                    }}
                  />
                ) : null}
                <div className="min-w-0 flex-1">
                  <strong className="block truncate text-xs font-medium text-foreground">
                    {item.displayName || item.resourceId}
                  </strong>
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                    <span>
                      {t(
                        RESOURCE_TYPE_LABEL_KEYS[
                          item.resourceType as keyof typeof RESOURCE_TYPE_LABEL_KEYS
                        ] ?? 'media.recycleTypeMedia',
                      )}
                    </span>
                    {item.resourceType === 'album' && item.sourceDetail ? (
                      <span>
                        · {t('media.recycleItemCount', { count: item.details?.itemCount ?? item.sourceDetail })}
                      </span>
                    ) : item.sourceDetail ? (
                      <span>· {item.sourceDetail}</span>
                    ) : null}
                  </div>
                  {item.recoverable === false ? (
                    <p className="m-0 text-[11px] font-medium text-destructive">
                      {t('media.recycleUnrecoverable')}
                    </p>
                  ) : null}
                </div>
              </div>
              <div className="flex shrink-0 gap-1.5">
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
            </li>
          ))}
        </ul>
      )}
      <PaginationBar {...binPaginationProps} />
    </Card>
  );
}
