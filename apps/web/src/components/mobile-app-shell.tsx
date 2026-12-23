import { Fragment, useEffect, useRef, useState } from 'react';
import {
  Link,
  Navigate,
  Outlet,
  useLocation,
  useNavigate,
} from 'react-router-dom';
import {
  APP_ROUTES,
  appPaths,
  hasShareEntry,
  isAdminPathname,
} from '@album-commerce/contracts';
import {
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Home,
  Images,
  LayoutGrid,
  Package,
  Plus,
  Search,
  Star,
  Store,
  Upload,
  User,
} from 'lucide-react';

import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from '@/components/ui/drawer.js';
import {
  defaultFeatureFlags,
  defaultTheme,
  resolveEffectiveLocale,
  sanitizePublicUrl,
  STORE_SETTINGS_CHANGED_EVENT,
  type StoreBootstrapSettings,
  useFeatureFlags,
  useI18n,
  usePublicSettings,
  useSellerSession,
  useTheme,
} from '../design-system.js';
import { adminApiGateway } from '../lib/admin-api-gateway.js';
import { readVisitorOnboardingProfile } from '../lib/visitor-profile.js';
import { MobileInlineLoading } from './mobile-inline-loading.js';
import { MobileTopBar } from './mobile-top-bar.js';
import { VisitorOnboardingDrawer } from './visitor-onboarding-drawer.js';
import styles from './mobile-app-shell.module.css';

type ShellRootTab = 'feed' | 'albums' | 'products' | 'catalog' | 'me';

interface BreadcrumbCrumb {
  label: string;
  to?: string;
}

interface SecondaryRouteMeta {
  title: string;
  isPageHeading: boolean;
  rootTab: ShellRootTab;
  crumbs: BreadcrumbCrumb[];
}

function normalizeShellPathname(pathname: string): string {
  return pathname.length > 1 && pathname.endsWith('/')
    ? pathname.slice(0, -1)
    : pathname;
}

// 统一计算页面所属的一级锚定 Tab 与多级面包屑（N1 - N2 - N3），确保顶栏锚定与底部按钮高亮一致
function resolveSecondaryRouteMeta(
  rawPathname: string,
  search: string,
  _locale: string,
  t: (key: string) => string,
  albumsTabTarget: string,
  inSellerContext: boolean,
): SecondaryRouteMeta | null {
  const pathname = normalizeShellPathname(rawPathname);
  const feedLabel = t('nav.feed');
  const albumsLabel = inSellerContext ? t('nav.albums') : t('nav.favorites');
  const meLabel = t('nav.me');

  const searchParams = new URLSearchParams(search);
  const isImageSearchMode =
    searchParams.get('m') === 'img' || searchParams.get('mode') === 'img';

  if (
    (pathname === APP_ROUTES.home && !isImageSearchMode) ||
    pathname === APP_ROUTES.feed ||
    pathname === APP_ROUTES.adminFeed ||
    pathname === APP_ROUTES.favorites ||
    pathname === APP_ROUTES.adminProducts ||
    (pathname === APP_ROUTES.settings && !inSellerContext) ||
    pathname === APP_ROUTES.adminHome ||
    pathname === APP_ROUTES.adminAlbums
  ) {
    return null;
  }

  if (pathname === APP_ROUTES.adminLogin) {
    const title = t('admin.nav.login');
    return {
      title,
      isPageHeading: true,
      rootTab: 'me',
      crumbs: [{ label: meLabel, to: APP_ROUTES.adminHome }, { label: title }],
    };
  }

  if (pathname === APP_ROUTES.home && isImageSearchMode) {
    const catalogLabel = t('nav.catalogSearch');
    const title = t('catalog.imageSearchTitle');
    return {
      title,
      isPageHeading: true,
      rootTab: 'catalog',
      crumbs: [
        { label: catalogLabel, to: APP_ROUTES.home },
        { label: title },
      ],
    };
  }
  if (pathname.startsWith('/albums/')) {
    const title = t('nav.albumDetails');
    return {
      title,
      isPageHeading: false,
      rootTab: 'albums',
      crumbs: [{ label: albumsLabel, to: albumsTabTarget }, { label: title }],
    };
  }
  if (pathname.startsWith('/products/')) {
    const title = t('nav.productDetails');
    const albumSlug = searchParams.get('album');
    if (albumSlug) {
      return {
        title,
        isPageHeading: false,
        rootTab: 'albums',
        crumbs: [
          { label: albumsLabel, to: albumsTabTarget },
          { label: t('nav.albumDetails'), to: appPaths.album(albumSlug) },
          { label: title },
        ],
      };
    }
    return {
      title,
      isPageHeading: false,
      rootTab: 'catalog',
      crumbs: [
        { label: t('nav.catalogSearch'), to: APP_ROUTES.home },
        { label: title },
      ],
    };
  }
  if (pathname.startsWith('/shares/')) {
    const title = t('share.accessTitle');
    return {
      title,
      isPageHeading: false,
      rootTab: 'albums',
      crumbs: [{ label: albumsLabel, to: albumsTabTarget }, { label: title }],
    };
  }
  if (pathname.startsWith('/orders/')) {
    const title = t('order.paymentPageTitle');
    return {
      title,
      isPageHeading: true,
      rootTab: 'feed',
      crumbs: [
        { label: feedLabel, to: APP_ROUTES.feed },
        { label: title },
      ],
    };
  }
  if (pathname === APP_ROUTES.privacy) {
    const title = t('store.privacy');
    return {
      title,
      isPageHeading: true,
      rootTab: 'feed',
      crumbs: [{ label: feedLabel, to: APP_ROUTES.feed }, { label: title }],
    };
  }
  if (pathname === APP_ROUTES.terms) {
    const title = t('store.terms');
    return {
      title,
      isPageHeading: true,
      rootTab: 'feed',
      crumbs: [{ label: feedLabel, to: APP_ROUTES.feed }, { label: title }],
    };
  }

  if (pathname === APP_ROUTES.adminMedia || pathname.startsWith(`${APP_ROUTES.adminMedia}/`)) {
    const title = t('admin.nav.mediaLibrary');
    return {
      title,
      isPageHeading: true,
      rootTab: 'me',
      crumbs: [{ label: meLabel, to: APP_ROUTES.adminHome }, { label: title }],
    };
  }
  if (pathname === APP_ROUTES.adminRecycleBin || pathname.startsWith(`${APP_ROUTES.adminRecycleBin}/`)) {
    const title = t('media.recycleBin');
    return {
      title,
      isPageHeading: true,
      rootTab: 'me',
      crumbs: [{ label: meLabel, to: APP_ROUTES.adminHome }, { label: title }],
    };
  }
  if (pathname.startsWith(APP_ROUTES.adminLeads)) {
    const title = t('admin.nav.inquiries');
    return {
      title,
      isPageHeading: true,
      rootTab: 'me',
      crumbs: [{ label: meLabel, to: APP_ROUTES.adminHome }, { label: title }],
    };
  }
  if (pathname.startsWith(`${APP_ROUTES.adminProducts}/`)) {
    const productsTitle = t('admin.nav.products');
    const pageTitle =
      pathname === APP_ROUTES.adminProductNew
        ? t('admin.nav.createProduct')
        : t('admin.nav.editProduct');
    return {
      title: pageTitle,
      isPageHeading: true,
      rootTab: 'products',
      crumbs: [
        { label: productsTitle, to: APP_ROUTES.adminProducts },
        { label: pageTitle },
      ],
    };
  }
  if (pathname.startsWith(`${APP_ROUTES.adminAlbums}/`)) {
    const editTitle = t('admin.nav.editAlbum');
    return {
      title: editTitle,
      isPageHeading: false,
      rootTab: 'albums',
      crumbs: [
        { label: albumsLabel, to: APP_ROUTES.adminAlbums },
        { label: editTitle },
      ],
    };
  }
  if (pathname.startsWith(APP_ROUTES.adminPricing)) {
    const title = t('admin.nav.customerPricing');
    return {
      title,
      isPageHeading: true,
      rootTab: 'me',
      crumbs: [{ label: meLabel, to: APP_ROUTES.adminHome }, { label: title }],
    };
  }
  if (pathname.startsWith(APP_ROUTES.adminOrders)) {
    const title = t('admin.nav.orders');
    return {
      title,
      isPageHeading: true,
      rootTab: 'me',
      crumbs: [{ label: meLabel, to: APP_ROUTES.adminHome }, { label: title }],
    };
  }
  if (pathname.startsWith(APP_ROUTES.adminComments)) {
    const title = t('admin.nav.comments');
    return {
      title,
      isPageHeading: true,
      rootTab: 'me',
      crumbs: [{ label: meLabel, to: APP_ROUTES.adminHome }, { label: title }],
    };
  }
  if (pathname.startsWith(APP_ROUTES.adminAnalytics)) {
    const title = t('admin.nav.analytics');
    return {
      title,
      isPageHeading: true,
      rootTab: 'me',
      crumbs: [{ label: meLabel, to: APP_ROUTES.adminHome }, { label: title }],
    };
  }
  if (pathname.startsWith(APP_ROUTES.adminSettings)) {
    const title = t('common.storeSettings');
    return {
      title,
      isPageHeading: true,
      rootTab: 'me',
      crumbs: [{ label: meLabel, to: APP_ROUTES.adminHome }, { label: title }],
    };
  }

  const fallback = t('nav.details');
  return {
    title: fallback,
    isPageHeading: false,
    rootTab: 'feed',
    crumbs: [{ label: feedLabel, to: APP_ROUTES.home }, { label: fallback }],
  };
}

export function MobileAppShell({ mode }: { mode: 'public' | 'admin' }) {
  const { locale, setLocale, setTimeZone, t } = useI18n();
  const { featureFlags, setFeatureFlags } = useFeatureFlags();
  const { setBrandStoreName, setTheme } = useTheme();
  const {
    storeName: publicStoreName,
    storeLogoUrl: publicStoreLogoUrl,
    publicSettingsLoaded,
    applyPosterCopy,
  } = usePublicSettings();
  const [adminBranding, setAdminBranding] = useState<{ storeName: string; logoUrl: string | null }>(
    { storeName: '', logoUrl: null },
  );
  const [adminBrandingReady, setAdminBrandingReady] = useState(mode !== 'admin');
  const {
    seller,
    sellerLoading,
    sellerChecked,
    ensureSellerSession,
  } = useSellerSession();
  const location = useLocation();
  const navigate = useNavigate();

  const [adminDesignLoading, setAdminDesignLoading] = useState(mode === 'admin');
  const [publishSheetOpen, setPublishSheetOpen] = useState(false);
  const [showBackToTop, setShowBackToTop] = useState(false);
  const [organizationRevision, setOrganizationRevision] = useState(0);
  const [settingsRevision, setSettingsRevision] = useState(0);
  const loadedAdminContextRef = useRef('');
  const [onboardingOpen, setOnboardingOpen] = useState(false);

  const isSeller = Boolean(seller);
  const inSellerContext = mode === 'admin' && isSeller;
  const showPublishTab = mode === 'admin' && isSeller;

  // 路由或锚点切换时自动关闭发布弹层
  useEffect(() => {
    setPublishSheetOpen(false);
  }, [location.hash, location.pathname, location.search]);

  // 监听组织切换与店铺设置保存事件（商家端更改工作区或保存配置后刷新后台顶栏）
  useEffect(() => {
    if (mode !== 'admin') return undefined;
    const onOrgChanged = () => {
      setAdminBrandingReady(false);
      setAdminDesignLoading(true);
      setOrganizationRevision((current) => current + 1);
    };
    const onSettingsChanged = () => {
      // 保留当前已渲染页面与顶栏品牌，静默刷新设置以避免 <Outlet /> 卸载闪烁
      setSettingsRevision((current) => current + 1);
    };
    window.addEventListener('album-commerce:organization-changed', onOrgChanged);
    window.addEventListener(STORE_SETTINGS_CHANGED_EVENT, onSettingsChanged);
    return () => {
      window.removeEventListener(
        'album-commerce:organization-changed',
        onOrgChanged,
      );
      window.removeEventListener(STORE_SETTINGS_CHANGED_EVENT, onSettingsChanged);
    };
  }, [mode]);

  const sellerId = seller?.id ?? null;
  const sellerOrgId = seller?.organizationId ?? null;

  // 仅当直接进入商家后台且尚未核验过会话时懒校验一次 /admin/auth/me；空状态默认用户端不主动请求
  useEffect(() => {
    if (mode !== 'admin') return;
    if (!sellerChecked) {
      void ensureSellerSession();
    }
  }, [ensureSellerSession, mode, sellerChecked]);

  // 公开模式仅以 /api/v1/public/settings（受 hasPublicCatalog 门禁控制）为准；管理模式仅更新后台局部品牌状态，防止空店态切回前台后泄漏店铺名
  useEffect(() => {
    if (mode !== 'admin') {
      loadedAdminContextRef.current = '';
      setAdminDesignLoading(false);
      return undefined;
    }
    if (!sellerId) {
      loadedAdminContextRef.current = '';
      setAdminDesignLoading(false);
      return undefined;
    }
    const controller = new AbortController();
    const adminContextKey = `${sellerId}:${sellerOrgId ?? ''}:${organizationRevision}`;
    if (loadedAdminContextRef.current !== adminContextKey) {
      loadedAdminContextRef.current = adminContextKey;
      setAdminDesignLoading(true);
    }
    void adminApiGateway
      .getSettings<StoreBootstrapSettings>({
        signal: controller.signal,
      })
      .then((settings) => {
        if (controller.signal.aborted) return;
        const rawSafeLogo = sanitizePublicUrl(settings.logoUrl) ?? null;
        const logoMediaMatch = rawSafeLogo?.match(
          /^\/media\/([A-Za-z0-9_-]+)\/(thumbnail|medium|original)$/,
        );
        const safeLogo =
          logoMediaMatch?.[1] && logoMediaMatch?.[2]
            ? adminApiGateway.paths.mediaPreview(
                logoMediaMatch[1],
                logoMediaMatch[2] as 'thumbnail' | 'medium' | 'original',
              )
            : rawSafeLogo;
        const nextName = settings.storeName?.trim() || '';
        setAdminBranding({ storeName: nextName, logoUrl: safeLogo });
        setBrandStoreName(nextName);
        applyPosterCopy(
          settings.sharePosterSubtitle ?? null,
          settings.sharePosterFooterText ?? null,
        );
        setAdminBrandingReady(true);
        setLocale(resolveEffectiveLocale(settings.locale), { persist: false });
        if (settings.timeZone) setTimeZone(settings.timeZone);
        setTheme({
          primaryColor: defaultTheme.primaryColor,
          accentColor: defaultTheme.accentColor,
          logoUrl: safeLogo,
        });
        setFeatureFlags({
          ...defaultFeatureFlags,
          ...(settings.featureFlags ?? {}),
        });
      })
      .catch((error: unknown) => {
        if (
          controller.signal.aborted ||
          (error instanceof DOMException && error.name === 'AbortError')
        ) {
          return;
        }
        setAdminBranding({ storeName: '', logoUrl: null });
        setBrandStoreName('');
        setAdminBrandingReady(true);
        setTheme(defaultTheme);
        setFeatureFlags(defaultFeatureFlags);
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setAdminDesignLoading(false);
          setAdminBrandingReady(true);
        }
      });
    return () => {
      controller.abort();
    };
  }, [
    applyPosterCopy,
    mode,
    organizationRevision,
    sellerId,
    sellerOrgId,
    setBrandStoreName,
    setFeatureFlags,
    setLocale,
    setTheme,
    setTimeZone,
    settingsRevision,
  ]);

  const normalizedPathname = normalizeShellPathname(location.pathname);
  const isShareImmersive =
    mode === 'public' &&
    (normalizedPathname === APP_ROUTES.shortLinkPattern ||
      normalizedPathname === '/unavailable' ||
      (normalizedPathname.startsWith('/shares/') ||
        ((normalizedPathname.startsWith('/albums/') ||
          normalizedPathname.startsWith('/products/')) &&
          hasShareEntry(location.search))));

  // 访客本地资料为空（空状态）访问站点普通公开路由时，弹出完善个人信息抽屉；分享沉浸入口页抑制打断
  useEffect(() => {
    if (
      mode !== 'public' ||
      isShareImmersive ||
      isAdminPathname(location.pathname) ||
      readVisitorOnboardingProfile()
    ) {
      setOnboardingOpen(false);
      return undefined;
    }
    setOnboardingOpen(true);
    return undefined;
  }, [isShareImmersive, location.pathname, mode]);

  // 监听滚动深度控制返回顶部悬浮钮
  useEffect(() => {
    const onScroll = () => setShowBackToTop(window.scrollY > 240);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  const storeName = mode === 'admin' ? adminBranding.storeName : publicStoreName;
  const storeLogoUrl = mode === 'admin' ? adminBranding.logoUrl : publicStoreLogoUrl;
  const brandingReady = mode === 'admin' ? adminBrandingReady : publicSettingsLoaded;
  const [logoLoaded, setLogoLoaded] = useState(false);
  const [logoLoadFailed, setLogoLoadFailed] = useState(false);

  // 所有 Hook 必须在任何条件 return 之前调用，避免未登录重定向帧触发 React #300 崩溃
  useEffect(() => {
    setLogoLoaded(false);
    setLogoLoadFailed(false);
  }, [storeLogoUrl]);

  if (mode === 'admin' && sellerChecked && !sellerLoading && !seller) {
    return <Navigate replace to={APP_ROUTES.adminLogin} />;
  }

  const designBlocked =
    mode === 'admin' &&
    ((!featureFlags.comments &&
      location.pathname.startsWith(APP_ROUTES.adminComments)) ||
      (!featureFlags.analytics &&
        location.pathname.startsWith(APP_ROUTES.adminAnalytics)) ||
      (location.pathname.startsWith(APP_ROUTES.adminLeads) &&
        seller?.role !== 'owner' &&
        seller?.role !== 'admin') ||
      (location.pathname.startsWith(APP_ROUTES.adminOrders) &&
        seller?.role !== 'owner' &&
        seller?.role !== 'admin') ||
      (location.pathname.startsWith(APP_ROUTES.adminSettings) &&
        seller?.role !== 'owner' &&
        seller?.role !== 'admin'));

  const loadingAdmin =
    mode === 'admin' && (!sellerChecked || sellerLoading || adminDesignLoading);
  const feedTabTarget = inSellerContext
    ? APP_ROUTES.adminFeed
    : APP_ROUTES.feed;
  const albumsTabTarget = inSellerContext
    ? APP_ROUTES.adminAlbums
    : APP_ROUTES.favorites;
  const meTabTarget = inSellerContext
    ? APP_ROUTES.adminHome
    : APP_ROUTES.settings;

  const secondaryMeta = resolveSecondaryRouteMeta(
    normalizedPathname,
    location.search,
    locale,
    t,
    albumsTabTarget,
    inSellerContext,
  );
  const isSecondaryRoute = secondaryMeta !== null;

  const activeRootTab: ShellRootTab = secondaryMeta
    ? secondaryMeta.rootTab
    : normalizedPathname === APP_ROUTES.favorites ||
        normalizedPathname === APP_ROUTES.adminAlbums
      ? 'albums'
      : inSellerContext && normalizedPathname === APP_ROUTES.adminProducts
        ? 'products'
        : normalizedPathname === APP_ROUTES.feed ||
            normalizedPathname === APP_ROUTES.adminFeed
          ? 'feed'
          : normalizedPathname === APP_ROUTES.settings ||
              normalizedPathname === APP_ROUTES.adminHome
            ? 'me'
            : 'catalog';

  const isFeedActive = activeRootTab === 'feed';
  const isAlbumsActive = activeRootTab === 'albums';
  const isProductsActive = activeRootTab === 'products';
  const isCatalogActive = activeRootTab === 'catalog';
  const isMeActive = activeRootTab === 'me';

  // 二级页面优先沿 SPA 历史栈返回上一页，直接打开深链接时兜底回到面包屑上一级或所属根入口
  function handleBackNavigation() {
    const historyIdx =
      typeof window.history.state?.idx === 'number' ? window.history.state.idx : 0;
    if (historyIdx > 0) {
      navigate(-1);
      return;
    }
    const parentCrumb =
      secondaryMeta && secondaryMeta.crumbs.length >= 2
        ? secondaryMeta.crumbs[secondaryMeta.crumbs.length - 2]?.to
        : undefined;
    navigate(parentCrumb ?? (inSellerContext ? APP_ROUTES.adminHome : APP_ROUTES.home), {
      replace: true,
    });
  }

  const publishActions = [
    {
      label: t('nav.publishProduct'),
      to: APP_ROUTES.adminProductNew,
      icon: Package,
    },
    {
      label: t('nav.createAlbum'),
      to: `${APP_ROUTES.adminAlbums}#admin-album-create-form`,
      icon: Images,
    },
    {
      label: t('nav.uploadMedia'),
      to: APP_ROUTES.adminMedia,
      icon: Upload,
    },
  ];

  const topBarLeft = isSecondaryRoute ? (
    <>
      <button
        aria-label={t('nav.back')}
        className={styles.topIconBtn}
        data-testid="mobile-shell-back"
        type="button"
        onClick={handleBackNavigation}
      >
        <ChevronLeft aria-hidden="true" className="size-4" strokeWidth={2} />
      </button>
      <nav
        aria-label={t('nav.breadcrumb')}
        className={styles.topBreadcrumb}
        data-testid="mobile-shell-breadcrumb"
      >
        {secondaryMeta.crumbs.map((crumb, index) => {
          const isLast = index === secondaryMeta.crumbs.length - 1;
          return (
            <Fragment key={`${crumb.label}-${index}`}>
              {index > 0 ? (
                <span aria-hidden="true" className={styles.topBreadcrumbSep}>
                  -
                </span>
              ) : null}
              {!isLast && crumb.to ? (
                <Link className={styles.topBreadcrumbLink} to={crumb.to}>
                  {crumb.label}
                </Link>
              ) : isLast ? (
                <span className={styles.topBreadcrumbCurrent}>
                  {secondaryMeta.isPageHeading ? (
                    <h1 className={styles.topPageTitle} data-testid="mobile-shell-page-title">
                      {crumb.label}
                    </h1>
                  ) : (
                    <span className={styles.topPageTitle} data-testid="mobile-shell-page-title">
                      {crumb.label}
                    </span>
                  )}
                </span>
              ) : (
                <span className={styles.topBreadcrumbParent}>{crumb.label}</span>
              )}
            </Fragment>
          );
        })}
      </nav>
    </>
  ) : brandingReady && (storeLogoUrl || storeName) ? (
    <Link
      className={styles.topBrandLink}
      to={inSellerContext ? APP_ROUTES.adminHome : APP_ROUTES.home}
    >
      {storeLogoUrl && !logoLoadFailed ? (
        <span className={styles.topLogo}>
          <img
            alt=""
            className={
              logoLoaded
                ? 'size-full object-cover opacity-100 transition-opacity duration-150'
                : 'size-full object-cover opacity-0'
            }
            src={storeLogoUrl}
            onError={() => setLogoLoadFailed(true)}
            onLoad={() => setLogoLoaded(true)}
          />
        </span>
      ) : storeName ? (
        <span aria-hidden="true" className={styles.topMark}>
          {storeName.slice(0, 1).toUpperCase()}
        </span>
      ) : (
        <span className={styles.topLogo}>
          <img alt="" className="size-full object-cover" src="/icons/icon.svg" />
        </span>
      )}
      {storeName ? (
        <span className={styles.topBrandName}>{storeName}</span>
      ) : null}
    </Link>
  ) : null;

  return (
    <div className={styles.shell}>
      {isShareImmersive ? null : <MobileTopBar left={topBarLeft} right={null} />}

      <div
        className={`${styles.content} ${isShareImmersive ? styles.contentImmersive : ''}`}
        data-testid={
          mode === 'public' ? 'public-mobile-shell-content' : 'admin-mobile-shell-content'
        }
      >
        {mode === 'admin' ? (
          <main>
            {loadingAdmin ? (
              <MobileInlineLoading
                label={
                  sellerLoading ? t('common.loading') : t('common.loadingSettings')
                }
                variant="dashboard"
              />
            ) : designBlocked ? (
              <Navigate replace to={APP_ROUTES.adminHome} />
            ) : (
              <Outlet />
            )}
          </main>
        ) : (
          <Outlet />
        )}
      </div>

      {isShareImmersive ? (
        <div
          className={styles.floatingActions}
          data-testid="share-floating-actions"
        >
          {showBackToTop ? (
            <button
              aria-label={t('common.backToTop')}
              className={styles.floatingCircleBtn}
              data-testid="share-back-to-top-fab"
              type="button"
              onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
            >
              <ArrowUp aria-hidden="true" className="size-4" strokeWidth={2} />
            </button>
          ) : null}
          <Link
            aria-label={t('common.enterStore')}
            className={styles.floatingCircleBtn}
            data-testid="share-enter-store-fab"
            title={t('common.enterStore')}
            to={APP_ROUTES.home}
          >
            <Store aria-hidden="true" className="size-4" strokeWidth={2} />
          </Link>
        </div>
      ) : showBackToTop ? (
        <button
          aria-label={t('common.backToTop')}
          className={styles.backToTop}
          type="button"
          onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
        >
          <ArrowUp aria-hidden="true" className="size-4" strokeWidth={2} />
        </button>
      ) : null}

      {isShareImmersive ? null : (
        <nav
          aria-label={
            mode === 'admin'
              ? t('common.sellerNavigation')
              : t('public.mobileNavigation')
          }
          className={styles.tabBar}
          data-tab-count={inSellerContext ? '5' : '4'}
        >
        <Link
          aria-current={isFeedActive ? 'page' : undefined}
          className={`${styles.tabItem} ${isFeedActive ? styles.tabActive : ''}`}
          to={feedTabTarget}
        >
          <Home aria-hidden="true" className="size-5 shrink-0" strokeWidth={1.9} />
          <span>{t('nav.tabFeed')}</span>
        </Link>

        <Link
          aria-current={isAlbumsActive ? 'page' : undefined}
          className={`${styles.tabItem} ${isAlbumsActive ? styles.tabActive : ''}`}
          to={albumsTabTarget}
        >
          {inSellerContext ? (
            <Images aria-hidden="true" className="size-5 shrink-0" strokeWidth={1.9} />
          ) : (
            <Star aria-hidden="true" className="size-5 shrink-0" strokeWidth={1.9} />
          )}
          <span>{inSellerContext ? t('nav.tabAdminAlbums') : t('nav.tabFavorites')}</span>
        </Link>

        {showPublishTab ? (
          <button
            aria-expanded={publishSheetOpen}
            aria-haspopup="dialog"
            aria-label={t('common.publish')}
            className={styles.publishButton}
            data-testid="public-tab-publish"
            type="button"
            onClick={() => setPublishSheetOpen((open) => !open)}
          >
            <span aria-hidden="true" className={styles.publishCircle}>
              <Plus className="size-5" strokeWidth={2.4} />
            </span>
            <span>{t('nav.tabPublish')}</span>
          </button>
        ) : (
          <Link
            aria-current={isCatalogActive ? 'page' : undefined}
            className={`${styles.tabItem} ${isCatalogActive ? styles.tabActive : ''}`}
            data-testid="public-tab-catalog"
            to={APP_ROUTES.home}
          >
            <Search aria-hidden="true" className="size-5 shrink-0" strokeWidth={1.9} />
            <span>{t('nav.tabCatalogSearch')}</span>
          </Link>
        )}

        {inSellerContext ? (
          <Link
            aria-current={isProductsActive ? 'page' : undefined}
            className={`${styles.tabItem} ${isProductsActive ? styles.tabActive : ''}`}
            data-testid="admin-tab-products"
            to={APP_ROUTES.adminProducts}
          >
            <Package aria-hidden="true" className="size-5 shrink-0" strokeWidth={1.9} />
            <span>{t('nav.tabAdminProducts')}</span>
          </Link>
        ) : null}

        <Link
          aria-current={isMeActive ? 'page' : undefined}
          className={`${styles.tabItem} ${isMeActive ? styles.tabActive : ''}`}
          to={meTabTarget}
        >
          {inSellerContext ? (
            <LayoutGrid aria-hidden="true" className="size-5 shrink-0" strokeWidth={1.9} />
          ) : (
            <User aria-hidden="true" className="size-5 shrink-0" strokeWidth={1.9} />
          )}
          <span>{inSellerContext ? t('nav.tabAdminMe') : t('nav.tabMe')}</span>
        </Link>
        </nav>
      )}

      {showPublishTab ? (
        <Drawer open={publishSheetOpen} onOpenChange={setPublishSheetOpen}>
          <DrawerContent aria-label={t('nav.publishMenuLabel')}>
            <DrawerHeader>
              <DrawerTitle>{t('nav.quickPublish')}</DrawerTitle>
              <DrawerDescription className="sr-only">
                {t('nav.choosePublishAction')}
              </DrawerDescription>
            </DrawerHeader>
            <div className="flex-1 divide-y divide-border overflow-y-auto pb-[max(1.25rem,env(safe-area-inset-bottom))]">
              {publishActions.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.to}
                    className="flex w-full items-center gap-3 rounded-none border-0 bg-card px-4 py-3 text-left shadow-none transition-colors"
                    data-slot="button"
                    type="button"
                    onClick={() => {
                      setPublishSheetOpen(false);
                      navigate(item.to);
                    }}
                  >
                    <Icon aria-hidden="true" className="size-4 shrink-0 text-primary" strokeWidth={2} />
                    <strong className="min-w-0 flex-1 text-sm font-medium text-foreground">
                      {item.label}
                    </strong>
                    <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                  </button>
                );
              })}
            </div>
          </DrawerContent>
        </Drawer>
      ) : null}

      {mode === 'public' && !isAdminPathname(location.pathname) ? (
        <VisitorOnboardingDrawer
          open={onboardingOpen}
          onOpenChange={setOnboardingOpen}
        />
      ) : null}
    </div>
  );
}
