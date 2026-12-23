import { Suspense, lazy, useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { APP_ROUTES } from '@album-commerce/contracts';

import { ErrorBoundary } from '@/components/error-boundary.js';
import { MaintenanceOverlay } from '@/components/maintenance-overlay.js';
import { Toaster } from '@/components/ui/toast.js';
import { PublicSettingsProvider, useI18n } from '@/design-system.js';
import { PwaStatus } from '@/pwa.js';
import { AdminLayout } from './pages/shared.js';

// 商家后台路由全部按需拆包加载
const AdminLoginPage = lazy(() => import('./pages/AdminLoginPage.js'));
const AdminDashboardPage = lazy(() => import('./pages/AdminDashboardPage.js'));
const AdminFeedPage = lazy(() => import('./pages/AdminFeedPage.js'));
const AdminProductsPage = lazy(() => import('./pages/AdminProductsPage.js'));
const AdminProductEditorPage = lazy(
  () => import('./pages/AdminProductEditorPage.js'),
);
const AdminAlbumsPage = lazy(() => import('./pages/AdminAlbumsPage.js'));
const AdminAlbumEditorPage = lazy(
  () => import('./pages/AdminAlbumEditorPage.js'),
);
const AdminCommentsPage = lazy(() => import('./pages/AdminCommentsPage.js'));
const AdminLeadsPage = lazy(() => import('./pages/AdminLeadsPage.js'));
const AdminOrdersPage = lazy(() => import('./pages/AdminOrdersPage.js'));
const AdminAnalyticsPage = lazy(() => import('./pages/AdminAnalyticsPage.js'));
const AdminSettingsPage = lazy(() => import('./pages/AdminSettingsPage.js'));
const AdminMediaPage = lazy(() =>
  import('./features/media.js').then((m) => ({ default: m.AdminMediaPage })),
);
const AdminRecycleBinPage = lazy(
  () => import('./pages/AdminRecycleBinPage.js'),
);
const AdminPricingPage = lazy(() =>
  import('./features/pricing.js').then((m) => ({ default: m.AdminPricingPage })),
);

function AdminLoadingFallback() {
  const { t } = useI18n();
  return (
    <div className="flex min-h-screen items-center justify-center bg-background text-sm text-muted-foreground">
      {t('common.loading')}
    </div>
  );
}

// 路由切换时自动复位滚动位置
function ScrollToTopOnRouteChange() {
  const { pathname, hash } = useLocation();
  useEffect(() => {
    if (hash) return;
    window.scrollTo({ top: 0, behavior: 'instant' });
  }, [hash, pathname]);
  return null;
}

export function App() {
  return (
    <BrowserRouter>
      <PublicSettingsProvider>
        <MaintenanceOverlay />
        <Toaster />
        <PwaStatus />
        <ScrollToTopOnRouteChange />
        <ErrorBoundary homeHref={APP_ROUTES.adminHome} scope="admin">
          <Suspense fallback={<AdminLoadingFallback />}>
            <Routes>
              <Route path={APP_ROUTES.adminLogin} element={<AdminLoginPage />} />
              <Route element={<AdminLayout />} path={APP_ROUTES.adminHome}>
                <Route element={<AdminDashboardPage />} index />
                <Route element={<AdminFeedPage />} path="feed" />
                <Route element={<AdminMediaPage />} path="media" />
                <Route element={<AdminRecycleBinPage />} path="recycle-bin" />
                <Route element={<AdminProductsPage />} path="products" />
                <Route element={<AdminPricingPage />} path="pricing" />
                <Route element={<AdminProductEditorPage />} path="products/new" />
                <Route element={<AdminProductEditorPage />} path="products/:id" />
                <Route element={<AdminAlbumsPage />} path="albums" />
                <Route element={<AdminAlbumEditorPage />} path="albums/:id" />
                <Route element={<AdminCommentsPage />} path="comments" />
                <Route element={<AdminLeadsPage />} path="leads" />
                <Route element={<AdminOrdersPage />} path="orders" />
                <Route element={<AdminAnalyticsPage />} path="analytics" />
                <Route element={<AdminSettingsPage />} path="settings" />
              </Route>
              <Route path="*" element={<Navigate replace to={APP_ROUTES.adminHome} />} />
            </Routes>
          </Suspense>
        </ErrorBoundary>
      </PublicSettingsProvider>
    </BrowserRouter>
  );
}
