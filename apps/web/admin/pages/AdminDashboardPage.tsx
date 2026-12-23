import { useCallback, useEffect, useRef, useState } from "react";
import { BarChart3, ChevronRight, Eye, EyeClosed, FolderOpen, Images, Inbox, MessageSquare, MessageSquareDot, MousePointerClick, Package, Plus, RefreshCw, Settings, ShoppingBag, Tags, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge.js";
import { Button } from "@/components/ui/button.js";
import { Link } from "react-router-dom";
import { adminApiGateway } from "@/lib/admin-api-gateway.js";
import { publicApiGateway } from "@/lib/public-api-gateway.js";
import { APP_ROUTES, appPaths, type LocalizedTextMap } from "@album-commerce/contracts";
import { MobileInlineEmpty } from "@/components/mobile-inline-empty.js";
import { MobileInlineLoading } from "@/components/mobile-inline-loading.js";
import { PaginationBar, useListPagination } from "@/components/pagination-bar.js";
import { PersonalizationSettingsPanel } from "@/components/personalization-settings-panel.js";
import {
  STORE_SETTINGS_CHANGED_EVENT,
  enumLabel,
  useI18n,
  usePublicSettings,
  useSellerSession,
} from "@/design-system.js";
import { StoreQrCard } from "../components/store-qr-card.js";

const DASHBOARD_POLL_INTERVAL_MS = 30_000;
const DASHBOARD_REFRESH_THROTTLE_MS = 3_000;

export function AdminDashboardPage() {
  const { t } = useI18n();
  const { seller } = useSellerSession();
  const { applyPosterCopy } = usePublicSettings();
  const canEditPosterCopy =
    seller?.role === "owner" || seller?.role === "admin";
  const handleSavePosterCopy = useCallback(
    async ({
      subtitle,
      footerText,
    }: {
      subtitle: LocalizedTextMap | null;
      footerText: LocalizedTextMap | null;
    }) => {
      const saved = await adminApiGateway.saveSettings<{
        sharePosterSubtitle?: LocalizedTextMap | string | null;
        sharePosterFooterText?: LocalizedTextMap | string | null;
      }>({
        sharePosterSubtitle: subtitle,
        sharePosterFooterText: footerText,
      });
      adminApiGateway.invalidateCache(adminApiGateway.paths.settings);
      publicApiGateway.invalidateCache(publicApiGateway.paths.public.settings);
      applyPosterCopy(
        saved?.sharePosterSubtitle !== undefined ? saved.sharePosterSubtitle : subtitle,
        saved?.sharePosterFooterText !== undefined ? saved.sharePosterFooterText : footerText,
      );
      window.dispatchEvent(new Event(STORE_SETTINGS_CHANGED_EVENT));
    },
    [applyPosterCopy],
  );
  const handleTranslatePosterCopy = useCallback(
    (payload: {
      sourceLocale: 'zh-CN' | 'en-US';
      targetLocale: 'zh-CN' | 'en-US';
      subtitle: string | null;
      footerText: string | null;
      signal?: AbortSignal;
    }) =>
      adminApiGateway.translatePosterCopy(
        {
          sourceLocale: payload.sourceLocale,
          targetLocale: payload.targetLocale,
          subtitle: payload.subtitle,
          footerText: payload.footerText,
        },
        payload.signal ? { signal: payload.signal } : {},
      ),
    [],
  );
  const handleRefreshPosterCopy = useCallback(async () => {
    adminApiGateway.invalidateCache(adminApiGateway.paths.settings);
    const latest = await adminApiGateway.getSettings<{
      sharePosterSubtitle?: LocalizedTextMap | string | null;
      sharePosterFooterText?: LocalizedTextMap | string | null;
    }>();
    applyPosterCopy(
      latest?.sharePosterSubtitle ?? null,
      latest?.sharePosterFooterText ?? null,
    );
  }, [applyPosterCopy]);
  const [dashboard, setDashboard] = useState<{
    totals: {
      totalViews: number;
      contactClicks: number;
      pendingComments: number;
      publishedProducts: number;
      pendingOrders: number;
      newLeads: number;
    };
    recentAlbums: Array<{
      id: string;
      title: string;
      slug: string;
      status: string;
    }>;
  } | null>(null);
  // 控制全部经营指标数值的统一显隐状态
  const [hideMetricValues, setHideMetricValues] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const {
    pagedItems: pagedRecentAlbums,
    paginationProps: recentAlbumsPaginationProps,
  } = useListPagination(dashboard?.recentAlbums ?? [], 5);
  const tRef = useRef(t);
  tRef.current = t;
  const mountedRef = useRef(true);
  const inFlightControllerRef = useRef<AbortController | null>(null);
  const lastFetchedAtRef = useRef(0);

  const fetchDashboard = useCallback(
    async (options?: { silent?: boolean; force?: boolean }) => {
      const silent = options?.silent ?? false;
      const force = options?.force ?? false;
      const now = Date.now();
      if (!force) {
        if (inFlightControllerRef.current) return;
        if (now - lastFetchedAtRef.current < DASHBOARD_REFRESH_THROTTLE_MS) {
          return;
        }
      } else if (inFlightControllerRef.current) {
        inFlightControllerRef.current.abort();
      }

      const controller = new AbortController();
      inFlightControllerRef.current = controller;
      if (!silent) {
        setLoading(true);
      } else {
        setRefreshing(true);
      }

      try {
        const data = await adminApiGateway.get<typeof dashboard>(
          adminApiGateway.paths.dashboard,
          { signal: controller.signal },
        );
        if (!mountedRef.current || controller.signal.aborted) return;
        setDashboard(data);
        setMessage(null);
        lastFetchedAtRef.current = Date.now();
      } catch (error: unknown) {
        if (
          !mountedRef.current ||
          controller.signal.aborted ||
          (error instanceof DOMException && error.name === 'AbortError')
        ) {
          return;
        }
        // 静默轮询失败且已有缓存数据时不覆盖界面，仅在首屏或手动刷新时提示
        if (!silent || force) {
          setMessage(
            error instanceof Error
              ? error.message
              : tRef.current('admin.dashboard.loadFailed'),
          );
        }
      } finally {
        if (inFlightControllerRef.current === controller) {
          inFlightControllerRef.current = null;
        }
        if (mountedRef.current) {
          if (!silent) setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [],
  );

  // 适配移动端可见性生命周期：前台每 30 秒静默刷新，后台切回 / BFCache 返回 / 重连立即补刷
  useEffect(() => {
    mountedRef.current = true;
    void fetchDashboard({ silent: false, force: true });

    let timerId: number | undefined;
    const stopPolling = () => {
      if (timerId !== undefined) {
        window.clearInterval(timerId);
        timerId = undefined;
      }
    };
    const startPolling = () => {
      if (
        timerId !== undefined ||
        (typeof document !== 'undefined' && document.visibilityState === 'hidden')
      ) {
        return;
      }
      timerId = window.setInterval(() => {
        if (document.visibilityState === 'visible') {
          void fetchDashboard({ silent: true });
        }
      }, DASHBOARD_POLL_INTERVAL_MS);
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        startPolling();
        void fetchDashboard({ silent: true });
      } else {
        stopPolling();
      }
    };
    const handlePageShow = () => {
      if (document.visibilityState === 'visible') {
        startPolling();
        void fetchDashboard({ silent: true });
      }
    };
    const handleOnline = () => {
      if (document.visibilityState === 'visible') {
        void fetchDashboard({ silent: true });
      }
    };

    startPolling();
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }
    window.addEventListener('pageshow', handlePageShow);
    window.addEventListener('online', handleOnline);

    return () => {
      mountedRef.current = false;
      stopPolling();
      inFlightControllerRef.current?.abort();
      inFlightControllerRef.current = null;
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
      window.removeEventListener('pageshow', handlePageShow);
      window.removeEventListener('online', handleOnline);
    };
  }, [fetchDashboard]);
  return (
    <section className="@container flex flex-col gap-2.5 sm:gap-3.5">
      {message ? (
        <p className="border-l-2 border-destructive bg-destructive/5 px-3 py-2 text-xs font-medium text-destructive" role="alert">
          {message}
        </p>
      ) : null}
      {loading ? (
        <MobileInlineLoading
          label={t('admin.dashboard.loading')}
          variant="dashboard"
        />
      ) : null}
      {dashboard ? (
        <>
          <div className="flex flex-col border-y border-border bg-card sm:border">
            <div className="flex items-center justify-between gap-2 border-b border-border px-2.5 py-1.5">
              <span className="text-[11px] text-muted-foreground">
                {t('admin.dashboard.liveHint')}
              </span>
              <Button
                aria-label={t('admin.dashboard.refreshMetrics')}
                className="h-6.5 min-h-0 gap-1 px-2 text-[11px] text-muted-foreground"
                data-slot="dashboard-refresh"
                disabled={refreshing}
                size="sm"
                type="button"
                variant="ghost"
                onClick={() => void fetchDashboard({ silent: true, force: true })}
              >
                <RefreshCw
                  aria-hidden="true"
                  className={refreshing ? 'size-3 animate-spin' : 'size-3'}
                />
                <span>{t('admin.dashboard.refreshMetrics')}</span>
              </Button>
            </div>
            {/* 合并 6 个核心指标为 3x2 分隔网格，支持跳转的指标数值高亮且点击跳转对应详情页，右上角切换数值显隐 */}
            <div className="grid grid-cols-3 gap-px bg-border">
              {([
                {
                  key: 'totalViews',
                  label: t('admin.dashboard.metric.totalViews'),
                  value: dashboard.totals.totalViews,
                  icon: Eye,
                  to: APP_ROUTES.adminAnalytics,
                },
                {
                  key: 'contactClicks',
                  label: t('admin.dashboard.metric.contactClicks'),
                  value: dashboard.totals.contactClicks,
                  icon: MousePointerClick,
                  to: APP_ROUTES.adminAnalytics,
                },
                {
                  key: 'pendingComments',
                  label: t('admin.dashboard.metric.pendingComments'),
                  value: dashboard.totals.pendingComments,
                  icon: MessageSquareDot,
                  to: APP_ROUTES.adminComments,
                },
                {
                  key: 'publishedProducts',
                  label: t('admin.dashboard.metric.publishedProducts'),
                  value: dashboard.totals.publishedProducts,
                  icon: Package,
                  to: APP_ROUTES.adminProducts,
                },
                {
                  key: 'pendingOrders',
                  label: t('admin.dashboard.metric.pendingOrders'),
                  value: dashboard.totals.pendingOrders,
                  icon: ShoppingBag,
                  to: APP_ROUTES.adminOrders,
                },
                {
                  key: 'newLeads',
                  label: t('admin.dashboard.metric.newLeads'),
                  value: dashboard.totals.newLeads,
                  icon: Inbox,
                  to: APP_ROUTES.adminLeads,
                },
              ] as Array<{
                key: string;
                label: string;
                value: number;
                icon: typeof Eye;
                to?: string;
              }>).map((metric) => {
                const Icon = hideMetricValues ? EyeClosed : metric.icon;
                return (
                  <div className="bg-card p-2.5 sm:p-3" key={metric.key}>
                    <div className="flex items-center justify-between gap-1 text-[11px] text-muted-foreground sm:text-xs">
                      {metric.to ? (
                        <Link
                          className="min-w-0 flex-1 truncate text-muted-foreground no-underline transition-colors hover:text-foreground"
                          to={metric.to}
                        >
                          {metric.label}
                        </Link>
                      ) : (
                        <span className="truncate">{metric.label}</span>
                      )}
                      <button
                        aria-label={
                          hideMetricValues
                            ? t('admin.dashboard.showMetric', { label: metric.label })
                            : t('admin.dashboard.hideMetric', { label: metric.label })
                        }
                        aria-pressed={hideMetricValues}
                        className="-m-1 inline-flex size-6 shrink-0 items-center justify-center rounded-[var(--ac-btn-radius)] text-muted-foreground transition-colors"
                        data-metric-toggle={metric.key}
                        data-slot="metric-toggle"
                        type="button"
                        onClick={() => setHideMetricValues((current) => !current)}
                      >
                        <Icon className="size-3.5 shrink-0" />
                      </button>
                    </div>
                    {metric.to ? (
                      <Link
                        className="mt-1 inline-block text-base font-bold text-primary tabular-nums underline decoration-primary/70 underline-offset-4 hover:decoration-primary sm:text-lg"
                        data-metric-link={metric.key}
                        to={metric.to}
                      >
                        {hideMetricValues ? '****' : metric.value}
                      </Link>
                    ) : (
                      <strong className="mt-1 block text-base font-bold text-foreground tabular-nums sm:text-lg">
                        {hideMetricValues ? '****' : metric.value}
                      </strong>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
          <section className="border-y border-border bg-card sm:border">
            <h2 className="m-0 border-b border-border px-3 py-2 text-xs font-semibold text-foreground sm:px-4 sm:text-sm">
              {t('admin.dashboard.quickActions')}
            </h2>
            <nav
              aria-label={t('admin.dashboard.quickActions')}
              className="grid grid-cols-2 divide-x divide-y divide-border @xl:grid-cols-4"
            >
              {[
                {
                  to: APP_ROUTES.adminProductNew,
                  label: t('admin.dashboard.newProduct'),
                  icon: Plus,
                },
                {
                  to: APP_ROUTES.adminLeads,
                  label: t('admin.nav.inquiries'),
                  icon: Inbox,
                },
                {
                  to: APP_ROUTES.adminAlbums,
                  label: t('admin.albums.title'),
                  icon: Images,
                },
                {
                  to: APP_ROUTES.adminMedia,
                  label: t('admin.nav.mediaLibrary'),
                  icon: FolderOpen,
                },
                {
                  to: APP_ROUTES.adminPricing,
                  label: t('admin.nav.customerPricing'),
                  icon: Tags,
                },
                {
                  to: APP_ROUTES.adminOrders,
                  label: t('admin.nav.orders'),
                  icon: ShoppingBag,
                },
                {
                  to: APP_ROUTES.adminComments,
                  label: t('admin.nav.comments'),
                  icon: MessageSquare,
                },
                {
                  to: APP_ROUTES.adminAnalytics,
                  label: t('admin.nav.analytics'),
                  icon: BarChart3,
                },
                {
                  to: APP_ROUTES.adminSettings,
                  label: t('common.storeSettings'),
                  icon: Settings,
                },
                {
                  to: APP_ROUTES.adminRecycleBin,
                  label: t('media.recycleBin'),
                  icon: Trash2,
                },
              ].map((item) => {
                const Icon = item.icon;
                const itemClassName =
                  "flex min-h-9 items-center gap-1.5 bg-card px-2.5 py-1.5 text-xs font-medium text-foreground no-underline transition-colors sm:min-h-10 sm:px-3";
                return (
                  <Link
                    key={item.to}
                    className={itemClassName}
                    to={item.to}
                  >
                    <Icon className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="truncate">{item.label}</span>
                  </Link>
                );
              })}
            </nav>
          </section>
          {/* 商家端「我的」页统一接入个性化设置公共模板（不含注销站内身份，仅 owner/admin 开放海报文案写入数据库） */}
          <PersonalizationSettingsPanel
            onRefreshPosterCopy={
              canEditPosterCopy ? handleRefreshPosterCopy : undefined
            }
            onSavePosterCopy={canEditPosterCopy ? handleSavePosterCopy : undefined}
            onTranslatePosterCopy={
              canEditPosterCopy ? handleTranslatePosterCopy : undefined
            }
          />
          {/* 店铺二维码迁移至商家端「我的」页，置于个性化设置下方 */}
          <StoreQrCard />
          <section className="border-y border-border bg-card sm:border">
            <div className="flex items-center justify-between border-b border-border px-3 py-2 sm:px-4">
              <h2 className="m-0 text-xs font-semibold text-foreground sm:text-sm">
                {t('admin.dashboard.recentAlbums')}
              </h2>
              <Button asChild size="sm" variant="ghost">
                <Link to={APP_ROUTES.adminAlbums}>
                  {t('admin.common.all')}
                  <ChevronRight className="size-3.5" />
                </Link>
              </Button>
            </div>
            {dashboard.recentAlbums.length ? (
              <>
                <ul className="m-0 list-none divide-y divide-border p-0">
                  {pagedRecentAlbums.map((album) => (
                    <li
                      className="flex items-center justify-between gap-2.5 px-3 py-2 sm:px-4 sm:py-2.5"
                      key={album.id}
                    >
                      <Link
                        className="min-w-0 flex-1 truncate text-xs font-medium text-foreground no-underline sm:text-sm"
                        to={appPaths.adminAlbumEdit(album.id)}
                      >
                        {album.title}
                      </Link>
                      <Badge
                        variant={
                          album.status === 'published'
                            ? 'brand'
                            : album.status === 'draft'
                              ? 'secondary'
                              : 'outline'
                        }
                      >
                        {enumLabel('publishStatus', album.status)}
                      </Badge>
                    </li>
                  ))}
                </ul>
                <div className="border-t border-border p-3">
                  <PaginationBar {...recentAlbumsPaginationProps} />
                </div>
              </>
            ) : (
              <div className="p-4">
                <MobileInlineEmpty
                  title={t('admin.dashboard.noAlbums')}
                />
              </div>
            )}
          </section>
        </>
      ) : null}
      {import.meta.env.VITE_APP_VERSION ? (
        <p
          className="m-0 py-2 text-center text-xs tabular-nums text-muted-foreground"
          data-testid="admin-app-version"
        >
          v{import.meta.env.VITE_APP_VERSION}
        </p>
      ) : null}
    </section>
  );
}
export default AdminDashboardPage;
