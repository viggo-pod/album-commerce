import { useEffect, useState } from "react";
import { Heart, Star, ThumbsDown, ThumbsUp } from "lucide-react";
import type { AdminReactionCounts } from "@album-commerce/contracts";
import { Select } from "@/components/ui/select.js";
import { adminApiGateway } from "@/lib/admin-api-gateway.js";
import { formatDateTime } from "@/lib/locale-format.js";
import { MobileInlineLoading } from "@/components/mobile-inline-loading.js";
import { PaginationBar, useListPagination } from "@/components/pagination-bar.js";
import { enumLabel, useI18n } from "@/design-system.js";
import { AdminReactionBadges } from "./shared.js";

export function AdminAnalyticsPage() {
  const { locale, timeZone, t } = useI18n();
  const [summary, setSummary] = useState<Record<string, number>>({});
  const [range, setRange] = useState<'7d' | '30d'>('7d');
  const [loading, setLoading] = useState(true);
  const [details, setDetails] = useState<{
    daily: Array<{ date: string; eventType: string; count: number }>;
    topAlbums: Array<{ id: string; title: string; views: number }>;
    topProducts: Array<{ id: string; name: string; views: number }>;
    footprints: Array<{
      targetType: 'album' | 'product';
      targetId: string;
      targetName: string;
      eventCounts: Record<string, number>;
      lastIntentAt: string;
    }>;
    reactionSummary: AdminReactionCounts;
    topReactions: Array<{
      targetType: 'album' | 'product';
      targetId: string;
      targetName: string;
      counts: AdminReactionCounts;
      total: number;
      lastReactionAt: string;
    }>;
  }>({
    daily: [],
    topAlbums: [],
    topProducts: [],
    footprints: [],
    reactionSummary: { like: 0, dislike: 0, interested: 0, favorite: 0 },
    topReactions: [],
  });
  const [message, setMessage] = useState<string | null>(null);
  const {
    pagedItems: pagedDaily,
    paginationProps: dailyPaginationProps,
  } = useListPagination(details.daily, 5);
  const {
    pagedItems: pagedTopAlbums,
    paginationProps: topAlbumsPaginationProps,
  } = useListPagination(details.topAlbums, 5);
  const {
    pagedItems: pagedTopProducts,
    paginationProps: topProductsPaginationProps,
  } = useListPagination(details.topProducts, 5);
  const {
    pagedItems: pagedFootprints,
    paginationProps: footprintsPaginationProps,
  } = useListPagination(details.footprints, 10);
  const {
    pagedItems: pagedTopReactions,
    paginationProps: topReactionsPaginationProps,
  } = useListPagination(details.topReactions, 10);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    void adminApiGateway.get<{
      counts: Record<string, number>;
      daily: Array<{ date: string; eventType: string; count: number }>;
      topAlbums: Array<{ id: string; title: string; views: number }>;
      topProducts: Array<{ id: string; name: string; views: number }>;
      footprints: Array<{
        targetType: 'album' | 'product';
        targetId: string;
        targetName: string;
        eventCounts: Record<string, number>;
        lastIntentAt: string;
      }>;
      reactionSummary?: AdminReactionCounts;
      topReactions?: Array<{
        targetType: 'album' | 'product';
        targetId: string;
        targetName: string;
        counts: AdminReactionCounts;
        total: number;
        lastReactionAt: string;
      }>;
    }>(adminApiGateway.withQuery(adminApiGateway.paths.analyticsSummary, { range }), {
      signal: controller.signal,
    })
      .then((data) => {
        if (controller.signal.aborted) return;
        setSummary(data.counts);
        setDetails({
          daily: data.daily,
          topAlbums: data.topAlbums,
          topProducts: data.topProducts,
          footprints: data.footprints,
          reactionSummary: data.reactionSummary ?? {
            like: 0,
            dislike: 0,
            interested: 0,
            favorite: 0,
          },
          topReactions: data.topReactions ?? [],
        });
      })
      .catch((error: unknown) => {
        if (
          controller.signal.aborted ||
          (error instanceof DOMException && error.name === 'AbortError')
        ) {
          return;
        }
        setMessage(
          error instanceof Error
            ? error.message
            : t('admin.analytics.loadFailed'),
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
    // 仅随统计周期 range 拉取数据，避免语言切换触发重复请求
  }, [range]);
  return (
    <section className="@container flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-end gap-2">
        <label className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
          <span>{t('admin.analytics.range')}</span>
          <Select
            className="w-auto min-w-32"
            value={range}
            onChange={(event) => setRange(event.target.value as '7d' | '30d')}
          >
            <option value="7d">{t('admin.analytics.last7Days')}</option>
            <option value="30d">{t('admin.analytics.last30Days')}</option>
          </Select>
        </label>
      </div>
      {message ? (
        <p className="m-0 rounded-[var(--ac-panel-radius)] border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs font-medium text-destructive" role="alert">
          {message}
        </p>
      ) : null}
      {loading ? (
        <MobileInlineLoading
          label={t('admin.analytics.loading')}
          variant="form"
        />
      ) : null}
      <div className="grid grid-cols-2 divide-x divide-y divide-border border-y border-border bg-card @xl:grid-cols-3 sm:border">
        {Object.entries(summary).length > 0 ? (
          Object.entries(summary).map(([key, value]) => (
            <div key={key} className="p-3.5">
              <span className="block truncate text-xs font-medium text-muted-foreground">
                {enumLabel('analyticsEvent', key)}
              </span>
              <strong className="mt-1 block text-lg font-semibold text-foreground tabular-nums">
                {value}
              </strong>
            </div>
          ))
        ) : (
          <div className="col-span-full p-4 text-xs text-muted-foreground">
            {t('admin.analytics.empty')}
          </div>
        )}
      </div>
      <section className="border-y border-border bg-card sm:border" data-testid="analytics-reaction-summary">
        <div className="border-b border-border px-4 py-2.5">
          <h2 className="m-0 text-sm font-semibold text-foreground">
            {t('admin.analytics.reactionSummaryTitle')}
          </h2>
        </div>
        <div className="grid grid-cols-2 divide-x divide-y divide-border @xl:grid-cols-4 @xl:divide-y-0">
          {(
            [
              { key: 'like', label: t('common.like'), Icon: ThumbsUp, value: details.reactionSummary.like },
              { key: 'interested', label: t('common.interested'), Icon: Heart, value: details.reactionSummary.interested },
              { key: 'favorite', label: t('common.favorite'), Icon: Star, value: details.reactionSummary.favorite },
              { key: 'dislike', label: t('common.dislike'), Icon: ThumbsDown, value: details.reactionSummary.dislike },
            ] as const
          ).map(({ key, label, Icon, value }) => (
            <div key={key} className="p-3.5">
              <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <Icon aria-hidden="true" className={key === 'dislike' ? 'size-3.5 shrink-0 text-destructive' : 'size-3.5 shrink-0'} />
                <span className="truncate">{label}</span>
              </span>
              <strong className={key === 'dislike' ? 'mt-1 block text-lg font-semibold tabular-nums text-destructive' : 'mt-1 block text-lg font-semibold tabular-nums text-foreground'}>
                {value}
              </strong>
            </div>
          ))}
        </div>
      </section>
      <section className="divide-y divide-border border-y border-border bg-card sm:border">
        <div className="p-4">
          <h2 className="m-0 mb-2.5 text-sm font-semibold text-foreground">
            {t('admin.analytics.dailyTrend')}
          </h2>
          {details.daily.length > 0 ? (
            <>
              <ul className="m-0 flex list-none flex-col divide-y divide-border p-0 text-xs">
                {pagedDaily.map((item) => (
                  <li
                    key={`${item.date}-${item.eventType}`}
                    className="flex items-center justify-between gap-2 py-2"
                  >
                    <span className="text-muted-foreground">
                      {item.date} · {enumLabel('analyticsEvent', item.eventType)}
                    </span>
                    <strong className="font-semibold text-foreground tabular-nums">
                      {item.count}
                    </strong>
                  </li>
                ))}
              </ul>
              <div className="pt-2">
                <PaginationBar {...dailyPaginationProps} />
              </div>
            </>
          ) : (
            <p className="m-0 text-xs text-muted-foreground">{t('admin.analytics.empty')}</p>
          )}
        </div>
        <div className="grid grid-cols-1 divide-y divide-border @xl:grid-cols-2 @xl:divide-x @xl:divide-y-0">
          <div className="p-4">
            <h2 className="m-0 mb-2.5 text-sm font-semibold text-foreground">
              {t('admin.analytics.topAlbums')}
            </h2>
            {details.topAlbums.length > 0 ? (
              <>
                <ul className="m-0 flex list-none flex-col divide-y divide-border p-0 text-xs">
                  {pagedTopAlbums.map((item, idx) => (
                    <li
                      key={`${item.id}-${idx}`}
                      className="flex items-center justify-between gap-2 py-2"
                    >
                      <span className="truncate text-foreground">{item.title}</span>
                      <span className="shrink-0 font-medium tabular-nums text-muted-foreground">{item.views}</span>
                    </li>
                  ))}
                </ul>
                <div className="pt-2">
                  <PaginationBar {...topAlbumsPaginationProps} />
                </div>
              </>
            ) : (
              <p className="m-0 text-xs text-muted-foreground">{t('admin.analytics.empty')}</p>
            )}
          </div>
          <div className="p-4">
            <h2 className="m-0 mb-2.5 text-sm font-semibold text-foreground">
              {t('admin.analytics.topProducts')}
            </h2>
            {details.topProducts.length > 0 ? (
              <>
                <ul className="m-0 flex list-none flex-col divide-y divide-border p-0 text-xs">
                  {pagedTopProducts.map((item, idx) => (
                    <li
                      key={`${item.id}-${idx}`}
                      className="flex items-center justify-between gap-2 py-2"
                    >
                      <span className="truncate text-foreground">{item.name}</span>
                      <span className="shrink-0 font-medium tabular-nums text-muted-foreground">{item.views}</span>
                    </li>
                  ))}
                </ul>
                <div className="pt-2">
                  <PaginationBar {...topProductsPaginationProps} />
                </div>
              </>
            ) : (
              <p className="m-0 text-xs text-muted-foreground">{t('admin.analytics.empty')}</p>
            )}
          </div>
        </div>
        <div className="p-4" data-testid="analytics-top-reactions">
          <h2 className="m-0 mb-2.5 text-sm font-semibold text-foreground">
            {t('admin.analytics.topReactions')}
          </h2>
          {details.topReactions.length > 0 ? (
            <>
              <ul
                aria-label={t('admin.analytics.topReactions')}
                className="m-0 flex list-none flex-col divide-y divide-border p-0 text-xs"
              >
                {pagedTopReactions.map((item) => (
                  <li
                    key={`reaction-${item.targetType}-${item.targetId}`}
                    className="flex flex-col gap-1.5 py-2.5"
                  >
                    <div className="flex items-baseline justify-between gap-2">
                      <strong className="truncate font-medium text-foreground">
                        {enumLabel('analyticsTarget', item.targetType)}: {item.targetName}
                      </strong>
                      <span className="shrink-0 text-[11px] text-muted-foreground">
                        {formatDateTime(item.lastReactionAt, locale, timeZone)}
                      </span>
                    </div>
                    <AdminReactionBadges counts={item.counts} />
                  </li>
                ))}
              </ul>
              <div className="pt-2">
                <PaginationBar {...topReactionsPaginationProps} />
              </div>
            </>
          ) : (
            <p className="m-0 text-xs text-muted-foreground">{t('admin.analytics.empty')}</p>
          )}
        </div>
        <div className="p-4">
          <h2 className="m-0 mb-2.5 text-sm font-semibold text-foreground">
            {t('admin.analytics.recentIntent')}
          </h2>
          {details.footprints.length > 0 ? (
            <>
              <ul
                aria-label={t('admin.analytics.recentIntent')}
                className="m-0 flex list-none flex-col divide-y divide-border p-0 text-xs"
              >
                {pagedFootprints.map((item) => (
                  <li
                    key={`${item.targetType}-${item.targetId}`}
                    className="flex flex-col gap-1 py-2"
                  >
                    <strong className="font-medium text-foreground">
                      {enumLabel('analyticsTarget', item.targetType)}: {item.targetName}
                    </strong>
                    <span className="text-muted-foreground">
                      {Object.entries(item.eventCounts)
                        .map(([eventType, count]) => `${enumLabel('analyticsEvent', eventType)} ${count}`)
                        .join(', ')}{' '}
                      · {formatDateTime(item.lastIntentAt, locale, timeZone)}
                    </span>
                  </li>
                ))}
              </ul>
              <div className="pt-2">
                <PaginationBar {...footprintsPaginationProps} />
              </div>
            </>
          ) : (
            <p className="m-0 text-xs text-muted-foreground">{t('admin.analytics.empty')}</p>
          )}
        </div>
      </section>
    </section>
  );
}
export default AdminAnalyticsPage;
