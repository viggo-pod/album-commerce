import { Suspense, lazy, useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { APP_ROUTES } from '@album-commerce/contracts';

import { ErrorBoundary } from '@/components/error-boundary.js';
import { MaintenanceOverlay } from '@/components/maintenance-overlay.js';
import { Toaster } from '@/components/ui/toast.js';
import {
  PublicSettingsProvider,
  useI18n,
  usePublicSettings,
} from '@/design-system.js';
import { PwaStatus } from '@/pwa.js';
import { PublicMobileLoadingState, PublicMobileShell } from './pages/shared.js';
import { StoreHomePage } from './pages/StoreHomePage.js';

// 公开次级页与全局浮层按需懒加载，缩短首屏脚本解析耗时
const CookieConsentBanner = lazy(
  () => import('@/components/cookie-consent-banner.js'),
);

const MyFavoritesPage = lazy(() =>
  import('./features/social.js').then((m) => ({ default: m.MyFavoritesPage })),
);
const UserSettingsPage = lazy(() =>
  import('./features/social.js').then((m) => ({ default: m.UserSettingsPage })),
);
const PublicAlbumPage = lazy(() => import('./pages/AlbumDetailPage.js'));
const PrivateShareAccessPage = lazy(
  () => import('./pages/PrivateShareAccessPage.js'),
);
const PublicProductSearchPage = lazy(() => import('./pages/CatalogPage.js'));
const PublicProductPage = lazy(() => import('./pages/ProductDetailPage.js'));
const PublicOrderPaymentPage = lazy(() => import('./pages/OrderPaymentPage.js'));
const ShortLinkRedirectPage = lazy(
  () => import('./pages/ShortLinkRedirectPage.js'),
);
const LegalPage = lazy(() => import('./pages/LegalPage.js'));

function RouteLoadingFallback() {
  const { t } = useI18n();
  return <PublicMobileLoadingState label={t('common.loading')} variant="album" />;
}

// 公开端首次进入时统一初始化一次店铺配置，避免跨页面与壳组件重复拉取
function PublicDesignBootstrap() {
  const { ensurePublicSettings } = usePublicSettings();

  useEffect(() => {
    ensurePublicSettings();
  }, [ensurePublicSettings]);

  return null;
}

// 路由切换且无锚点时自动复位页面滚动位置
function ScrollToTopOnRouteChange() {
  const { pathname, hash } = useLocation();
  useEffect(() => {
    if (hash) return;
    window.scrollTo({ top: 0, behavior: 'instant' });
    const shell = document.querySelector<HTMLElement>(
      '[data-testid="public-mobile-shell-content"]',
    );
    if (shell) shell.scrollTop = 0;
  }, [hash, pathname]);
  return null;
}

export function App() {
  return (
    <BrowserRouter>
      <PublicSettingsProvider>
        <MaintenanceOverlay />
        <PwaStatus />
        <Toaster />
        <Suspense fallback={null}>
          <CookieConsentBanner />
        </Suspense>
        <PublicDesignBootstrap />
        <ScrollToTopOnRouteChange />
        <ErrorBoundary homeHref={APP_ROUTES.home} scope="public">
          <Suspense fallback={<RouteLoadingFallback />}>
            <Routes>
              <Route element={<PublicMobileShell />}>
                <Route path={APP_ROUTES.home} element={<PublicProductSearchPage />} />
                <Route path={APP_ROUTES.feed} element={<StoreHomePage />} />
                <Route path={APP_ROUTES.favorites} element={<MyFavoritesPage />} />
                <Route path="/albums" element={<Navigate replace to={APP_ROUTES.favorites} />} />
                <Route path={APP_ROUTES.shortLinkPattern} element={<ShortLinkRedirectPage />} />
                <Route path="/unavailable" element={<ShortLinkRedirectPage />} />
                <Route path={APP_ROUTES.albumPattern} element={<PublicAlbumPage />} />
                <Route path={APP_ROUTES.sharePattern} element={<PrivateShareAccessPage />} />
                <Route path="/catalog" element={<Navigate replace to={APP_ROUTES.home} />} />
                <Route path={APP_ROUTES.productPattern} element={<PublicProductPage />} />
                <Route
                  path={APP_ROUTES.orderPayPattern}
                  element={<PublicOrderPaymentPage />}
                />
                <Route path={APP_ROUTES.privacy} element={<LegalPage kind="privacy" />} />
                <Route path={APP_ROUTES.terms} element={<LegalPage kind="terms" />} />
                <Route path="/privacy" element={<Navigate replace to={APP_ROUTES.privacy} />} />
                <Route path="/terms" element={<Navigate replace to={APP_ROUTES.terms} />} />
                <Route path={APP_ROUTES.settings} element={<UserSettingsPage />} />
                <Route path="*" element={<Navigate replace to={APP_ROUTES.home} />} />
              </Route>
            </Routes>
          </Suspense>
        </ErrorBoundary>
      </PublicSettingsProvider>
    </BrowserRouter>
  );
}
