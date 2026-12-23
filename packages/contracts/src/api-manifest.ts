// 全系统统一 API 网关清单与路径构造器（前后端唯一权威来源）

export type ApiMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export type ApiAuthScope = 'public' | 'social' | 'admin' | 'webhook';

export interface ApiEndpointSpec {
  id: string;
  domain: string;
  method: ApiMethod;
  path: string;
  auth: ApiAuthScope;
  summary: string;
}

/** 为基础 API 路径拼接规范化的查询参数，跳过空值。 */
export function withApiQuery(
  path: string,
  params?: Record<string, string | number | boolean | null | undefined>,
): string {
  if (!params) return path;
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    search.set(key, String(value));
  }
  const qs = search.toString();
  return qs ? `${path}?${qs}` : path;
}

// 统一 API 清单（涵盖全量后端网关路由，前后端共享校准）
export const API_MANIFEST: readonly ApiEndpointSpec[] = [
  // 系统健康检查与媒体/短链网关入口
  { id: 'health.live', domain: 'health', method: 'GET', path: '/health/live', auth: 'public', summary: 'Liveness probe' },
  { id: 'health.ready', domain: 'health', method: 'GET', path: '/health/ready', auth: 'public', summary: 'Readiness probe' },
  { id: 'media.variant.get', domain: 'media', method: 'GET', path: '/media/:id/:variant', auth: 'public', summary: 'Serve public media image or variant' },
  { id: 'shortLink.redirect', domain: 'public', method: 'GET', path: '/to', auth: 'public', summary: 'Unified short-link redirect to internal canonical route' },
  { id: 'public.shortLinks.create', domain: 'public', method: 'POST', path: '/api/v1/public/short-links', auth: 'public', summary: 'Create or reuse unified Base62 short link code' },
  { id: 'public.shortLinks.resolve', domain: 'public', method: 'GET', path: '/api/v1/public/short-links/:code', auth: 'public', summary: 'Resolve unified short link code to internal target' },

  // 公开与用户端接口
  { id: 'public.settings.get', domain: 'public', method: 'GET', path: '/api/v1/public/settings', auth: 'public', summary: 'Get store public settings and theme' },
  { id: 'public.albums.list', domain: 'public', method: 'GET', path: '/api/v1/public/albums', auth: 'public', summary: 'List published public albums' },
  { id: 'public.albums.get', domain: 'public', method: 'GET', path: '/api/v1/public/albums/:slug', auth: 'public', summary: 'Get published album detail by short code' },
  { id: 'public.categories.list', domain: 'public', method: 'GET', path: '/api/v1/public/categories', auth: 'public', summary: 'List public categories' },
  { id: 'public.products.list', domain: 'public', method: 'GET', path: '/api/v1/public/products', auth: 'public', summary: 'Search and list public products' },
  { id: 'public.products.imageSearch', domain: 'public', method: 'POST', path: '/api/v1/public/products/image-search', auth: 'public', summary: 'Search products by uploaded image' },
  { id: 'public.products.get', domain: 'public', method: 'GET', path: '/api/v1/public/products/:slug', auth: 'public', summary: 'Get public product detail by short code' },
  { id: 'public.shareAccess.post', domain: 'public', method: 'POST', path: '/api/v1/public/share-link-access', auth: 'public', summary: 'Verify private album short share code' },
  { id: 'public.pricing.preview', domain: 'public', method: 'POST', path: '/api/v1/public/pricing/preview', auth: 'public', summary: 'Preview customer group pricing' },
  { id: 'public.reactions.toggle', domain: 'public', method: 'PUT', path: '/api/v1/public/reactions/:targetType/:targetId', auth: 'public', summary: 'Toggle like/dislike reaction' },
  { id: 'public.interests.toggle', domain: 'public', method: 'PUT', path: '/api/v1/public/interests/:targetType/:targetId', auth: 'public', summary: 'Toggle interested mark' },
  { id: 'public.favorites.toggle', domain: 'public', method: 'PUT', path: '/api/v1/public/favorites/:targetType/:targetId', auth: 'public', summary: 'Toggle favorite mark' },
  { id: 'public.favorites.products', domain: 'public', method: 'GET', path: '/api/v1/public/favorites/products', auth: 'public', summary: 'List current visitor favorited published products' },
  { id: 'public.interactionState.get', domain: 'public', method: 'GET', path: '/api/v1/public/interaction-state/:targetType/:targetId', auth: 'public', summary: 'Get visitor interaction state' },
  { id: 'public.comments.list', domain: 'public', method: 'GET', path: '/api/v1/public/comments/:targetType/:targetId', auth: 'public', summary: 'List approved comments' },
  { id: 'public.comments.create', domain: 'public', method: 'POST', path: '/api/v1/public/comments', auth: 'public', summary: 'Submit comment' },
  { id: 'public.contactClicks.create', domain: 'public', method: 'POST', path: '/api/v1/public/contact-clicks', auth: 'public', summary: 'Track external contact click' },
  { id: 'public.events.create', domain: 'public', method: 'POST', path: '/api/v1/public/events', auth: 'public', summary: 'Record public analytics event' },
  { id: 'public.clientErrors.report', domain: 'analytics', method: 'POST', path: '/api/v1/public/client-errors', auth: 'public', summary: 'Report sanitized client runtime error from ErrorBoundary' },
  { id: 'public.leads.create', domain: 'public', method: 'POST', path: '/api/v1/public/leads', auth: 'public', summary: 'Submit buyer inquiry lead' },
  { id: 'public.orders.create', domain: 'public', method: 'POST', path: '/api/v1/public/orders', auth: 'public', summary: 'Create buyer order' },
  { id: 'public.orders.checkout', domain: 'public', method: 'POST', path: '/api/v1/public/orders/:id/checkout', auth: 'public', summary: 'Start payment checkout for order' },
  { id: 'public.orders.paymentStatus', domain: 'public', method: 'GET', path: '/api/v1/public/orders/:id/payment-status', auth: 'public', summary: 'Poll order payment status' },
  { id: 'public.push.get', domain: 'public', method: 'GET', path: '/api/v1/public/push-subscription', auth: 'public', summary: 'Get push subscription status' },
  { id: 'public.push.save', domain: 'public', method: 'POST', path: '/api/v1/public/push-subscription', auth: 'public', summary: 'Register push subscription' },
  { id: 'public.push.delete', domain: 'public', method: 'DELETE', path: '/api/v1/public/push-subscription', auth: 'public', summary: 'Remove push subscription' },

  // 个人档案、数据导出、身份注销与独立转存相册接口
  { id: 'social.me.get', domain: 'social', method: 'GET', path: '/api/v1/social/me', auth: 'social', summary: 'Get or initialize 6-char Base62 user profile' },
  { id: 'social.me.patch', domain: 'social', method: 'PATCH', path: '/api/v1/social/me', auth: 'social', summary: 'Update profile and social links' },
  { id: 'social.me.export', domain: 'social', method: 'GET', path: '/api/v1/social/me/export', auth: 'social', summary: 'Export personal social data' },
  { id: 'social.me.delete', domain: 'social', method: 'DELETE', path: '/api/v1/social/me', auth: 'social', summary: 'Delete personal social profile and saved albums' },
  { id: 'social.albums.list', domain: 'social', method: 'GET', path: '/api/v1/social/albums', auth: 'social', summary: 'List saved/reposted personal albums' },
  { id: 'social.albums.save', domain: 'social', method: 'POST', path: '/api/v1/social/albums', auth: 'social', summary: 'Save independent album copy without multi-level commission' },
  { id: 'social.albums.remove', domain: 'social', method: 'DELETE', path: '/api/v1/social/albums/:slug', auth: 'social', summary: 'Remove saved album from personal workspace' },

  // 商家认证接口
  { id: 'admin.auth.login', domain: 'auth', method: 'POST', path: '/api/v1/admin/auth/login', auth: 'public', summary: 'Admin sign in' },
  { id: 'admin.auth.refresh', domain: 'auth', method: 'POST', path: '/api/v1/admin/auth/refresh', auth: 'admin', summary: 'Refresh admin session token' },
  { id: 'admin.auth.logout', domain: 'auth', method: 'POST', path: '/api/v1/admin/auth/logout', auth: 'admin', summary: 'Sign out current session' },
  { id: 'admin.auth.me', domain: 'auth', method: 'GET', path: '/api/v1/admin/auth/me', auth: 'admin', summary: 'Get current admin user and organization' },

  // 商家业务概览、分析、审计、设置
  { id: 'admin.dashboard.get', domain: 'analytics', method: 'GET', path: '/api/v1/admin/dashboard', auth: 'admin', summary: 'Get seller dashboard metrics' },
  { id: 'admin.analytics.summary', domain: 'analytics', method: 'GET', path: '/api/v1/admin/analytics/summary', auth: 'admin', summary: 'Get store analytics summary' },
  { id: 'admin.metrics.get', domain: 'analytics', method: 'GET', path: '/api/v1/admin/metrics', auth: 'admin', summary: 'Get authenticated API runtime and business observability metrics' },
  { id: 'admin.reactions.list', domain: 'analytics', method: 'GET', path: '/api/v1/admin/reactions', auth: 'admin', summary: 'List visitor reactions for admin feed' },
  { id: 'admin.auditLogs.list', domain: 'analytics', method: 'GET', path: '/api/v1/admin/audit-logs', auth: 'admin', summary: 'List audit logs' },
  { id: 'admin.settings.get', domain: 'settings', method: 'GET', path: '/api/v1/admin/settings', auth: 'admin', summary: 'Get admin store settings' },
  { id: 'admin.settings.put', domain: 'settings', method: 'PUT', path: '/api/v1/admin/settings', auth: 'admin', summary: 'Update admin store settings' },
  { id: 'admin.settings.posterCopyTranslate', domain: 'settings', method: 'POST', path: '/api/v1/admin/settings/poster-copy/translate', auth: 'admin', summary: 'Translate store poster copy between zh-CN and en-US' },

  // 相册与私密分享管理
  { id: 'admin.albums.list', domain: 'albums', method: 'GET', path: '/api/v1/admin/albums', auth: 'admin', summary: 'List seller albums' },
  { id: 'admin.albums.create', domain: 'albums', method: 'POST', path: '/api/v1/admin/albums', auth: 'admin', summary: 'Create album with short Base62 code' },
  { id: 'admin.albums.get', domain: 'albums', method: 'GET', path: '/api/v1/admin/albums/:id', auth: 'admin', summary: 'Get album detail' },
  { id: 'admin.albums.patch', domain: 'albums', method: 'PATCH', path: '/api/v1/admin/albums/:id', auth: 'admin', summary: 'Update album' },
  { id: 'admin.albums.items', domain: 'albums', method: 'PUT', path: '/api/v1/admin/albums/:id/items', auth: 'admin', summary: 'Set album products' },
  { id: 'admin.albums.publish', domain: 'albums', method: 'POST', path: '/api/v1/admin/albums/:id/publish', auth: 'admin', summary: 'Publish album' },
  { id: 'admin.albums.archive', domain: 'albums', method: 'POST', path: '/api/v1/admin/albums/:id/archive', auth: 'admin', summary: 'Archive album' },
  { id: 'admin.albums.draft', domain: 'albums', method: 'POST', path: '/api/v1/admin/albums/:id/draft', auth: 'admin', summary: 'Move album back to draft' },
  { id: 'admin.albums.restore', domain: 'albums', method: 'POST', path: '/api/v1/admin/albums/:id/restore', auth: 'admin', summary: 'Restore deleted album' },
  { id: 'admin.albums.delete', domain: 'albums', method: 'DELETE', path: '/api/v1/admin/albums/:id', auth: 'admin', summary: 'Soft delete album' },
  { id: 'admin.albums.shareLinks.create', domain: 'shares', method: 'POST', path: '/api/v1/admin/albums/:id/share-links', auth: 'admin', summary: 'Create short Base62 private share link' },
  { id: 'admin.albums.shareLinks.list', domain: 'shares', method: 'GET', path: '/api/v1/admin/albums/:id/share-links', auth: 'admin', summary: 'List album share links' },
  { id: 'admin.albums.shareLinks.delete', domain: 'shares', method: 'DELETE', path: '/api/v1/admin/albums/:id/share-links/:shareLinkId', auth: 'admin', summary: 'Revoke share link' },

  // 商品、分类、品牌、标签与批量操作
  { id: 'admin.products.list', domain: 'products', method: 'GET', path: '/api/v1/admin/products', auth: 'admin', summary: 'List seller products' },
  { id: 'admin.products.search', domain: 'products', method: 'GET', path: '/api/v1/admin/products/search', auth: 'admin', summary: 'Search seller products' },
  { id: 'admin.products.create', domain: 'products', method: 'POST', path: '/api/v1/admin/products', auth: 'admin', summary: 'Create product with short Base62 code' },
  { id: 'admin.products.get', domain: 'products', method: 'GET', path: '/api/v1/admin/products/:id', auth: 'admin', summary: 'Get product detail' },
  { id: 'admin.products.patch', domain: 'products', method: 'PATCH', path: '/api/v1/admin/products/:id', auth: 'admin', summary: 'Update product' },
  { id: 'admin.products.batchStatus', domain: 'products', method: 'POST', path: '/api/v1/admin/products/batch-status', auth: 'admin', summary: 'Batch update product status' },
  { id: 'admin.products.publish', domain: 'products', method: 'POST', path: '/api/v1/admin/products/:id/publish', auth: 'admin', summary: 'Publish product' },
  { id: 'admin.products.archive', domain: 'products', method: 'POST', path: '/api/v1/admin/products/:id/archive', auth: 'admin', summary: 'Archive product' },
  { id: 'admin.products.draft', domain: 'products', method: 'POST', path: '/api/v1/admin/products/:id/draft', auth: 'admin', summary: 'Move product back to draft' },
  { id: 'admin.products.copy', domain: 'products', method: 'POST', path: '/api/v1/admin/products/:id/copy', auth: 'admin', summary: 'Duplicate product' },
  { id: 'admin.products.restore', domain: 'products', method: 'POST', path: '/api/v1/admin/products/:id/restore', auth: 'admin', summary: 'Restore deleted product' },
  { id: 'admin.products.delete', domain: 'products', method: 'DELETE', path: '/api/v1/admin/products/:id', auth: 'admin', summary: 'Delete product' },
  { id: 'admin.brands.list', domain: 'products', method: 'GET', path: '/api/v1/admin/brands', auth: 'admin', summary: 'List brands' },
  { id: 'admin.brands.create', domain: 'products', method: 'POST', path: '/api/v1/admin/brands', auth: 'admin', summary: 'Create brand' },
  { id: 'admin.categories.list', domain: 'products', method: 'GET', path: '/api/v1/admin/categories', auth: 'admin', summary: 'List categories' },
  { id: 'admin.categories.create', domain: 'products', method: 'POST', path: '/api/v1/admin/categories', auth: 'admin', summary: 'Create category' },
  { id: 'admin.tags.list', domain: 'products', method: 'GET', path: '/api/v1/admin/tags', auth: 'admin', summary: 'List tags' },
  { id: 'admin.tags.create', domain: 'products', method: 'POST', path: '/api/v1/admin/tags', auth: 'admin', summary: 'Create tag' },

  // 批量调价、自动关联与目录同步
  { id: 'admin.priceChanges.preview', domain: 'storeOps', method: 'POST', path: '/api/v1/admin/price-changes/preview', auth: 'admin', summary: 'Preview batch price change' },
  { id: 'admin.priceChanges.get', domain: 'storeOps', method: 'GET', path: '/api/v1/admin/price-changes/:id', auth: 'admin', summary: 'Get batch price change job' },
  { id: 'admin.priceChanges.apply', domain: 'storeOps', method: 'POST', path: '/api/v1/admin/price-changes/:id/apply', auth: 'admin', summary: 'Apply batch price change' },
  { id: 'admin.priceChanges.rollback', domain: 'storeOps', method: 'POST', path: '/api/v1/admin/price-changes/:id/rollback', auth: 'admin', summary: 'Rollback batch price change' },
  { id: 'admin.media.autoLink', domain: 'storeOps', method: 'POST', path: '/api/v1/admin/media/auto-link', auth: 'admin', summary: 'Auto-link media to products' },
  { id: 'admin.catalogSyncJobs.create', domain: 'storeOps', method: 'POST', path: '/api/v1/admin/catalog-sync-jobs', auth: 'admin', summary: 'Start catalog sync job' },
  { id: 'admin.catalogSyncJobs.get', domain: 'storeOps', method: 'GET', path: '/api/v1/admin/catalog-sync-jobs/:id', auth: 'admin', summary: 'Get catalog sync job' },

  // 目录导入
  { id: 'admin.catalogImports.preview', domain: 'catalogImports', method: 'POST', path: '/api/v1/admin/catalog-imports/preview', auth: 'admin', summary: 'Preview catalog import' },
  { id: 'admin.catalogImports.execute', domain: 'catalogImports', method: 'POST', path: '/api/v1/admin/catalog-imports/execute', auth: 'admin', summary: 'Execute catalog import' },
  { id: 'admin.catalogImports.retry', domain: 'catalogImports', method: 'POST', path: '/api/v1/admin/catalog-imports/:id/retry', auth: 'admin', summary: 'Retry failed catalog import' },
  { id: 'admin.catalogImports.errors', domain: 'catalogImports', method: 'GET', path: '/api/v1/admin/catalog-imports/:id/errors', auth: 'admin', summary: 'Get catalog import errors' },

  // 媒体素材库与分片上传
  { id: 'admin.media.upload', domain: 'media', method: 'POST', path: '/api/v1/admin/media', auth: 'admin', summary: 'Upload media file' },
  { id: 'admin.media.preflight', domain: 'media', method: 'POST', path: '/api/v1/admin/media/preflight', auth: 'admin', summary: 'Preflight batch media hashes for instant upload dedup' },
  { id: 'admin.media.list', domain: 'media', method: 'GET', path: '/api/v1/admin/media', auth: 'admin', summary: 'List media assets' },
  { id: 'admin.media.export', domain: 'media', method: 'POST', path: '/api/v1/admin/media/export', auth: 'admin', summary: 'Export media bundle' },
  { id: 'admin.media.retryProcessing', domain: 'media', method: 'POST', path: '/api/v1/admin/media/:id/retry-processing', auth: 'admin', summary: 'Retry failed media processing' },
  { id: 'admin.media.similar', domain: 'media', method: 'POST', path: '/api/v1/admin/media/similar', auth: 'admin', summary: 'Find similar media' },
  { id: 'admin.media.similarityRebuild', domain: 'media', method: 'POST', path: '/api/v1/admin/media/similarity/rebuild', auth: 'admin', summary: 'Rebuild image similarity index' },
  { id: 'admin.media.folders.list', domain: 'media', method: 'GET', path: '/api/v1/admin/media/folders', auth: 'admin', summary: 'List media folders' },
  { id: 'admin.media.folders.create', domain: 'media', method: 'POST', path: '/api/v1/admin/media/folders', auth: 'admin', summary: 'Create media folder' },
  { id: 'admin.media.tags.list', domain: 'media', method: 'GET', path: '/api/v1/admin/media/tags', auth: 'admin', summary: 'List media tags' },
  { id: 'admin.media.tags.create', domain: 'media', method: 'POST', path: '/api/v1/admin/media/tags', auth: 'admin', summary: 'Create media tag' },
  { id: 'admin.media.batch', domain: 'media', method: 'PATCH', path: '/api/v1/admin/media/batch', auth: 'admin', summary: 'Batch media actions' },
  { id: 'admin.media.order', domain: 'media', method: 'PUT', path: '/api/v1/admin/media/order', auth: 'admin', summary: 'Update media display order' },
  { id: 'admin.media.preview', domain: 'media', method: 'GET', path: '/api/v1/admin/media/:id/preview/:variant', auth: 'admin', summary: 'Preview admin media variant' },
  { id: 'admin.media.uploads.create', domain: 'media', method: 'POST', path: '/api/v1/admin/media/uploads', auth: 'admin', summary: 'Create resumable media upload session' },
  { id: 'admin.media.uploads.patch', domain: 'media', method: 'PATCH', path: '/api/v1/admin/media/uploads/:sessionId', auth: 'admin', summary: 'Upload chunk for resumable upload' },
  { id: 'admin.media.uploads.complete', domain: 'media', method: 'POST', path: '/api/v1/admin/media/uploads/:sessionId/complete', auth: 'admin', summary: 'Complete resumable upload' },
  { id: 'admin.media.uploads.delete', domain: 'media', method: 'DELETE', path: '/api/v1/admin/media/uploads/:sessionId', auth: 'admin', summary: 'Cancel resumable upload session' },
  { id: 'admin.media.delete', domain: 'media', method: 'DELETE', path: '/api/v1/admin/media/:id', auth: 'admin', summary: 'Soft delete media item' },

  // 评论审核与客户询价线索
  { id: 'admin.comments.list', domain: 'engagement', method: 'GET', path: '/api/v1/admin/comments', auth: 'admin', summary: 'List comments for moderation' },
  { id: 'admin.comments.approve', domain: 'engagement', method: 'POST', path: '/api/v1/admin/comments/:id/approve', auth: 'admin', summary: 'Approve comment' },
  { id: 'admin.comments.hide', domain: 'engagement', method: 'POST', path: '/api/v1/admin/comments/:id/hide', auth: 'admin', summary: 'Hide comment' },
  { id: 'admin.comments.restore', domain: 'engagement', method: 'POST', path: '/api/v1/admin/comments/:id/restore', auth: 'admin', summary: 'Restore deleted comment to pending' },
  { id: 'admin.comments.delete', domain: 'engagement', method: 'DELETE', path: '/api/v1/admin/comments/:id', auth: 'admin', summary: 'Delete comment' },
  { id: 'admin.leads.list', domain: 'leads', method: 'GET', path: '/api/v1/admin/leads', auth: 'admin', summary: 'List buyer leads' },
  { id: 'admin.visitors.list', domain: 'leads', method: 'GET', path: '/api/v1/admin/visitors', auth: 'admin', summary: 'List registered storefront visitors and social profiles' },
  { id: 'admin.leads.patch', domain: 'leads', method: 'PATCH', path: '/api/v1/admin/leads/:id', auth: 'admin', summary: 'Update buyer lead' },
  { id: 'admin.leads.delete', domain: 'leads', method: 'DELETE', path: '/api/v1/admin/leads/:id', auth: 'admin', summary: 'Delete buyer lead' },

  // 订单、优惠券与支付
  { id: 'admin.orders.list', domain: 'orders', method: 'GET', path: '/api/v1/admin/orders', auth: 'admin', summary: 'List orders' },
  { id: 'admin.orders.exportCsv', domain: 'orders', method: 'GET', path: '/api/v1/admin/orders/export.csv', auth: 'admin', summary: 'Export orders CSV' },
  { id: 'admin.orders.get', domain: 'orders', method: 'GET', path: '/api/v1/admin/orders/:id', auth: 'admin', summary: 'Get order detail' },
  { id: 'admin.orders.patch', domain: 'orders', method: 'PATCH', path: '/api/v1/admin/orders/:id', auth: 'admin', summary: 'Update order status' },
  { id: 'admin.orders.cashPayment', domain: 'payments', method: 'POST', path: '/api/v1/admin/orders/:id/cash-payment', auth: 'admin', summary: 'Record cash payment' },
  { id: 'admin.coupons.list', domain: 'orders', method: 'GET', path: '/api/v1/admin/coupons', auth: 'admin', summary: 'List coupons' },
  { id: 'admin.coupons.create', domain: 'orders', method: 'POST', path: '/api/v1/admin/coupons', auth: 'admin', summary: 'Create coupon' },
  { id: 'admin.coupons.patch', domain: 'orders', method: 'PATCH', path: '/api/v1/admin/coupons/:id', auth: 'admin', summary: 'Update coupon' },

  // 客户分组定价
  { id: 'admin.pricingGroups.list', domain: 'pricing', method: 'GET', path: '/api/v1/admin/pricing-groups', auth: 'admin', summary: 'List pricing groups' },
  { id: 'admin.pricingGroups.create', domain: 'pricing', method: 'POST', path: '/api/v1/admin/pricing-groups', auth: 'admin', summary: 'Create pricing group' },
  { id: 'admin.pricingGroups.rules.list', domain: 'pricing', method: 'GET', path: '/api/v1/admin/pricing-groups/:id/rules', auth: 'admin', summary: 'List pricing group rules' },
  { id: 'admin.pricingGroups.rules.create', domain: 'pricing', method: 'POST', path: '/api/v1/admin/pricing-groups/:id/rules', auth: 'admin', summary: 'Create or update pricing rule' },
  { id: 'admin.pricingRules.delete', domain: 'pricing', method: 'DELETE', path: '/api/v1/admin/pricing-rules/:id', auth: 'admin', summary: 'Delete pricing rule' },
  { id: 'admin.pricing.preview', domain: 'pricing', method: 'POST', path: '/api/v1/admin/pricing/preview', auth: 'admin', summary: 'Preview admin customer pricing' },

  // 隐私合规导出、存储生命周期与上新推送
  { id: 'admin.newArrivals.summary', domain: 'notifications', method: 'GET', path: '/api/v1/admin/new-arrivals/summary', auth: 'admin', summary: 'Get new arrival campaigns, subscriber reach, and config' },
  { id: 'admin.newArrivals.update', domain: 'notifications', method: 'PATCH', path: '/api/v1/admin/new-arrivals/:id', auth: 'admin', summary: 'Update pending new arrival campaign copy' },
  { id: 'admin.newArrivals.sendNow', domain: 'notifications', method: 'POST', path: '/api/v1/admin/new-arrivals/:id/send-now', auth: 'admin', summary: 'Flush pending new arrival campaign immediately' },
  { id: 'admin.newArrivals.cancel', domain: 'notifications', method: 'POST', path: '/api/v1/admin/new-arrivals/:id/cancel', auth: 'admin', summary: 'Cancel pending new arrival campaign' },
  { id: 'admin.newArrivals.test', domain: 'notifications', method: 'POST', path: '/api/v1/admin/new-arrivals/test', auth: 'admin', summary: 'Send preview Web Push notification to current device' },
  { id: 'admin.privacy.export', domain: 'privacy', method: 'GET', path: '/api/v1/admin/privacy/export', auth: 'admin', summary: 'Export personal GDPR archive' },
  { id: 'admin.storage.usage', domain: 'storage', method: 'GET', path: '/api/v1/admin/storage/usage', auth: 'admin', summary: 'Get storage usage' },
  { id: 'admin.storage.recycleBin.list', domain: 'storage', method: 'GET', path: '/api/v1/admin/storage/recycle-bin', auth: 'admin', summary: 'List recycle bin items' },
  { id: 'admin.storage.recycleBin.restore', domain: 'storage', method: 'POST', path: '/api/v1/admin/storage/recycle-bin/:id/restore', auth: 'admin', summary: 'Restore item from recycle bin' },
  { id: 'admin.storage.recycleBin.purge', domain: 'storage', method: 'POST', path: '/api/v1/admin/storage/recycle-bin/:id/purge', auth: 'admin', summary: 'Purge item from recycle bin' },

  // 第三方 Webhook
  { id: 'webhooks.stripe', domain: 'webhooks', method: 'POST', path: '/api/v1/webhooks/stripe', auth: 'webhook', summary: 'Stripe payment webhook' },
] as const;

const enc = (value: string) => encodeURIComponent(value);

// 全系统 API 路径构造器（消除前端硬编码路径）
export const apiPaths = {
  health: {
    live: '/health/live',
    ready: '/health/ready',
  },
  public: {
    settings: '/api/v1/public/settings',
    shortLinks: '/api/v1/public/short-links',
    shortLinkResolve: (code: string) => `/api/v1/public/short-links/${enc(code)}`,
    albums: '/api/v1/public/albums',
    album: (slug: string) => `/api/v1/public/albums/${enc(slug)}`,
    categories: '/api/v1/public/categories',
    products: '/api/v1/public/products',
    product: (slug: string) => `/api/v1/public/products/${enc(slug)}`,
    imageSearch: '/api/v1/public/products/image-search',
    shareLinkAccess: '/api/v1/public/share-link-access',
    pricingPreview: '/api/v1/public/pricing/preview',
    interactionState: (targetType: string, targetId: string) =>
      `/api/v1/public/interaction-state/${enc(targetType)}/${enc(targetId)}`,
    reaction: (targetType: string, targetId: string) =>
      `/api/v1/public/reactions/${enc(targetType)}/${enc(targetId)}`,
    interactionAction: (
      kind: 'interests' | 'favorites',
      targetType: string,
      targetId: string,
    ) => `/api/v1/public/${kind}/${enc(targetType)}/${enc(targetId)}`,
    favoriteProducts: '/api/v1/public/favorites/products',
    comments: '/api/v1/public/comments',
    commentsTarget: (targetType: string, targetId: string) =>
      `/api/v1/public/comments/${enc(targetType)}/${enc(targetId)}`,
    contactClicks: '/api/v1/public/contact-clicks',
    events: '/api/v1/public/events',
    clientErrors: '/api/v1/public/client-errors',
    leads: '/api/v1/public/leads',
    orders: '/api/v1/public/orders',
    orderCheckout: (id: string) => `/api/v1/public/orders/${enc(id)}/checkout`,
    orderPaymentStatus: (id: string) =>
      `/api/v1/public/orders/${enc(id)}/payment-status`,
    pushSubscription: '/api/v1/public/push-subscription',
  },
  social: {
    me: '/api/v1/social/me',
    meExport: '/api/v1/social/me/export',
    albums: '/api/v1/social/albums',
    album: (slug: string) => `/api/v1/social/albums/${enc(slug)}`,
  },
  admin: {
    login: '/api/v1/admin/auth/login',
    refresh: '/api/v1/admin/auth/refresh',
    logout: '/api/v1/admin/auth/logout',
    me: '/api/v1/admin/auth/me',
    dashboard: '/api/v1/admin/dashboard',
    analyticsSummary: '/api/v1/admin/analytics/summary',
    metrics: '/api/v1/admin/metrics',
    reactions: '/api/v1/admin/reactions',
    auditLogs: '/api/v1/admin/audit-logs',
    settings: '/api/v1/admin/settings',
    posterCopyTranslate: '/api/v1/admin/settings/poster-copy/translate',
    products: '/api/v1/admin/products',
    productsSearch: '/api/v1/admin/products/search',
    productsBatchStatus: '/api/v1/admin/products/batch-status',
    product: (id: string) => `/api/v1/admin/products/${enc(id)}`,
    productAction: (id: string, action: 'publish' | 'archive' | 'draft' | 'copy' | 'restore') =>
      `/api/v1/admin/products/${enc(id)}/${action}`,
    brands: '/api/v1/admin/brands',
    categories: '/api/v1/admin/categories',
    tags: '/api/v1/admin/tags',
    albums: '/api/v1/admin/albums',
    album: (id: string) => `/api/v1/admin/albums/${enc(id)}`,
    albumItems: (id: string) => `/api/v1/admin/albums/${enc(id)}/items`,
    albumAction: (id: string, action: 'publish' | 'archive' | 'draft' | 'restore') =>
      `/api/v1/admin/albums/${enc(id)}/${action}`,
    albumShareLinks: (id: string) => `/api/v1/admin/albums/${enc(id)}/share-links`,
    albumShareLink: (albumId: string, shareLinkId: string) =>
      `/api/v1/admin/albums/${enc(albumId)}/share-links/${enc(shareLinkId)}`,
    media: '/api/v1/admin/media',
    mediaPreflight: '/api/v1/admin/media/preflight',
    mediaItem: (id: string) => `/api/v1/admin/media/${enc(id)}`,
    mediaRetryProcessing: (id: string) =>
      `/api/v1/admin/media/${enc(id)}/retry-processing`,
    mediaPreview: (id: string, variant: string) =>
      `/api/v1/admin/media/${enc(id)}/preview/${enc(variant)}`,
    mediaFolders: '/api/v1/admin/media/folders',
    mediaTags: '/api/v1/admin/media/tags',
    mediaBatch: '/api/v1/admin/media/batch',
    mediaOrder: '/api/v1/admin/media/order',
    mediaExport: '/api/v1/admin/media/export',
    mediaSimilar: '/api/v1/admin/media/similar',
    mediaSimilarityRebuild: '/api/v1/admin/media/similarity/rebuild',
    mediaAutoLink: '/api/v1/admin/media/auto-link',
    mediaUploads: '/api/v1/admin/media/uploads',
    mediaUploadSession: (sessionId: string) =>
      `/api/v1/admin/media/uploads/${enc(sessionId)}`,
    mediaUploadComplete: (sessionId: string) =>
      `/api/v1/admin/media/uploads/${enc(sessionId)}/complete`,
    comments: '/api/v1/admin/comments',
    comment: (id: string) => `/api/v1/admin/comments/${enc(id)}`,
    commentAction: (id: string, action: 'approve' | 'hide' | 'restore') =>
      `/api/v1/admin/comments/${enc(id)}/${action}`,
    leads: '/api/v1/admin/leads',
    visitors: '/api/v1/admin/visitors',
    lead: (id: string) => `/api/v1/admin/leads/${enc(id)}`,
    orders: '/api/v1/admin/orders',
    ordersExportCsv: '/api/v1/admin/orders/export.csv',
    order: (id: string) => `/api/v1/admin/orders/${enc(id)}`,
    orderCashPayment: (id: string) =>
      `/api/v1/admin/orders/${enc(id)}/cash-payment`,
    coupons: '/api/v1/admin/coupons',
    coupon: (id: string) => `/api/v1/admin/coupons/${enc(id)}`,
    pricingGroups: '/api/v1/admin/pricing-groups',
    pricingGroupRules: (groupId: string) =>
      `/api/v1/admin/pricing-groups/${enc(groupId)}/rules`,
    pricingRule: (ruleId: string) =>
      `/api/v1/admin/pricing-rules/${enc(ruleId)}`,
    pricingPreview: '/api/v1/admin/pricing/preview',
    priceChangesPreview: '/api/v1/admin/price-changes/preview',
    priceChangeApply: (id: string) =>
      `/api/v1/admin/price-changes/${enc(id)}/apply`,
    priceChangeRollback: (id: string) =>
      `/api/v1/admin/price-changes/${enc(id)}/rollback`,
    catalogImportsPreview: '/api/v1/admin/catalog-imports/preview',
    catalogImportsExecute: '/api/v1/admin/catalog-imports/execute',
    catalogImportRetry: (id: string) =>
      `/api/v1/admin/catalog-imports/${enc(id)}/retry`,
    catalogImportErrors: (id: string) =>
      `/api/v1/admin/catalog-imports/${enc(id)}/errors`,
    catalogSyncJobs: '/api/v1/admin/catalog-sync-jobs',
    storageUsage: '/api/v1/admin/storage/usage',
    storageRecycleBin: '/api/v1/admin/storage/recycle-bin',
    storageRecycleAction: (id: string, action: 'restore' | 'purge') =>
      `/api/v1/admin/storage/recycle-bin/${enc(id)}/${action}`,
    privacyExport: '/api/v1/admin/privacy/export',
    newArrivalsSummary: '/api/v1/admin/new-arrivals/summary',
    newArrivalCampaign: (id: string) => `/api/v1/admin/new-arrivals/${enc(id)}`,
    newArrivalCampaignSendNow: (id: string) =>
      `/api/v1/admin/new-arrivals/${enc(id)}/send-now`,
    newArrivalCampaignCancel: (id: string) =>
      `/api/v1/admin/new-arrivals/${enc(id)}/cancel`,
    newArrivalTest: '/api/v1/admin/new-arrivals/test',
  },
} as const;
