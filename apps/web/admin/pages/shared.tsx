import type { AdminReactionCounts, SocialLinkItem } from '@album-commerce/contracts';
import { Heart, Star, ThumbsDown, ThumbsUp } from 'lucide-react';
import { Badge } from '@/components/ui/badge.js';
import { MobileAppShell } from "@/components/mobile-app-shell.js";
import { type EditableLegalComplianceSettings, sanitizePublicUrl, useI18n } from "@/design-system.js";
import { adminApiGateway } from "@/lib/admin-api-gateway.js";
import { readRoleItem, writeRoleItem } from "@/lib/role-storage.js";
import { cn } from '@/lib/utils.js';

export type { AdminReactionCounts };

// 商家设备凭证键名（经 role-storage 拼接为 ac:admin:device-id）
export const DEVICE_ID_STORAGE_NAME = 'device-id';

export function isDeviceId(value: string | null): value is string {
  return (
    value !== null &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}

function createDeviceId(): string | undefined {
  if (typeof crypto === 'undefined' || !crypto.randomUUID) return undefined;
  return crypto.randomUUID();
}

export async function getDeviceId(
  options: { persist?: boolean } = {},
): Promise<string | undefined> {
  const { persist = true } = options;
  if (typeof window !== 'undefined') {
    const stored = readRoleItem(DEVICE_ID_STORAGE_NAME, { role: 'admin' });
    if (isDeviceId(stored)) return stored;
    const deviceId = createDeviceId();
    // 未勾选“记住设备”时仅在内存生成本次登录临时 ID，避免先落盘再删除产生冗余设备记录
    if (deviceId && persist) {
      writeRoleItem(DEVICE_ID_STORAGE_NAME, deviceId, { role: 'admin' });
    }
    return deviceId;
  }
  return createDeviceId();
}

export async function persistDeviceId(deviceId: string): Promise<void> {
  writeRoleItem(DEVICE_ID_STORAGE_NAME, deviceId, { role: 'admin' });
}

export interface StoreSettings extends Partial<EditableLegalComplianceSettings> {
  storeName?: string;
  logoUrl?: string | null;
  defaultCurrency?: string | null;
  socialLinks?: SocialLinkItem[];
  commentAutoPublish?: boolean;
  uploadMaxBytes?: number;
  locale?: 'zh-CN' | 'en-US';
  timeZone?: string;
  featureFlags?: {
    comments?: boolean;
    analytics?: boolean;
    reactions?: boolean;
    downloads?: boolean;
    stripePayment?: boolean;
    emailReceipt?: boolean;
  };
  /** 仅读服务端状态：是否已在环境变量配置有效 Stripe 密钥对 */
  stripeConfigured?: boolean;
  /** 仅读服务端状态：是否已在环境变量启用并配齐买家 Email 灾备回执 SMTP */
  emailReceiptConfigured?: boolean;
  /** 仅读服务端状态：是否已配置飞书 Webhook 通道 */
  feishuWebhookConfigured?: boolean;
  /** 仅读服务端状态：是否已配置 Google 云盘异步订单归档 */
  gdriveOrderArchiveConfigured?: boolean;
  /** 仅读服务端状态：是否已配置 Linux 本地订单归档目录 */
  orderArchiveDirConfigured?: boolean;
}

export interface ArrivalPublishNotice {
  campaignId?: string | null;
  windowEndsAt?: string | null;
  qualifiedCount?: number;
  silent?: boolean;
  publiclyVisible?: boolean;
  publiclyVisibleCount?: number;
}

export interface ArrivalPublishResponse {
  data?: unknown;
  arrivalNotice?: ArrivalPublishNotice | null;
}

/** 根据后端发布接口返回的 arrivalNotice 生成包含上新入队数或公域挂靠提示的反馈文案。 */
export function buildArrivalPublishMessage(
  scope: 'product' | 'album',
  baseMessage: string,
  response: ArrivalPublishResponse | null | undefined,
  t: (key: string, params?: Record<string, string | number>) => string,
): string {
  const notice = response?.arrivalNotice;
  if (!notice) return baseMessage;
  const qualifiedCount = notice.qualifiedCount ?? 0;
  if (notice.campaignId && qualifiedCount > 0) {
    const key =
      scope === 'album'
        ? 'admin.albums.arrivalQueued'
        : 'admin.products.arrivalQueued';
    return `${baseMessage} · ${t(key, { count: qualifiedCount })}`;
  }
  if (
    scope === 'product' &&
    (notice.publiclyVisible === false || notice.publiclyVisibleCount === 0)
  ) {
    return `${baseMessage} · ${t('admin.products.needPublicAlbumHint')}`;
  }
  return baseMessage;
}

export interface AdminProduct {
  id: string;
  name: string;
  slug: string;
  status: string;
  priceAmount: number | null;
  currency: string;
  specification?: string | null;
  itemNumber?: string | null;
  availability?: string;
  brandId?: string | null;
  minOrderQuantity?: number;
  mixBatchRule?: string | null;
  categories?: Array<{ id: string; name: string; slug: string }>;
  reactionCounts?: AdminReactionCounts;
}

export interface ProductSearchMeta {
  page: number;
  pageSize: number;
  total: number;
  hasNext: boolean;
}

export interface AdminProductSearchResult {
  items: AdminProduct[];
  meta: ProductSearchMeta;
}

export type AdminProductMediaEntry =
  | { mediaId: string; sortOrder: number; role: string }
  | { product_media?: { mediaId?: string | null }; media?: { id?: string | null } };

export function extractProductMediaId(entry: AdminProductMediaEntry): string {
  if ('mediaId' in entry && typeof entry.mediaId === 'string') {
    return entry.mediaId;
  }
  if ('media' in entry && entry.media?.id) {
    return entry.media.id;
  }
  if ('product_media' in entry && entry.product_media?.mediaId) {
    return entry.product_media.mediaId;
  }
  return '';
}

export interface AdminProductDetail extends AdminProduct {
  summary: string | null;
  description: string;
  specification: string | null;
  sku: string | null;
  itemNumber: string | null;
  brandId: string | null;
  minOrderQuantity: number;
  mixBatchRule: string | null;
  brand: AdminTaxonomy | null;
  variants: Array<{
    name: string;
    sku: string;
    itemNumber: string | null;
    specification: string | null;
    priceAmount: number | null;
    currency: string;
    availability: string;
    minOrderQuantity: number;
    mixBatchRule: string | null;
  }>;
  coverMediaId: string | null;
  media: AdminProductMediaEntry[];
  categories: AdminTaxonomy[];
  tags: AdminTaxonomy[];
}

export interface AdminTaxonomy {
  id: string;
  name: string;
  slug: string;
}

export interface CatalogImportPreview {
  importId: string;
  sourceName: string;
  columns: string[];
  rows: Array<Record<string, string>>;
  rowCount: number;
  suggestedMapping: Record<string, string>;
}

export interface CatalogImportResult {
  status: string;
  rowCount: number;
  successCount: number;
  failedCount: number;
  errors: Array<{ row: number; message: string }>;
}

export interface PriceChangeBatch {
  id: string;
  status: 'preview' | 'applied' | 'rolled_back';
  changes: Array<{
    productId: string;
    variantId: string | null;
    beforeAmount: number;
    afterAmount: number;
    currency: string;
  }>;
}

export interface CatalogSyncJob {
  id: string;
  status: string;
  totalCount: number;
  completedCount: number;
}

export const catalogImportFields = [
  'name',
  'sku',
  'itemNumber',
  'specification',
  'priceAmount',
  'currency',
  'availability',
  'brand',
  'category',
  'tags',
  'minOrderQuantity',
  'mixBatchRule',
] as const;

export interface AdminAlbum {
  id: string;
  title: string;
  slug: string;
  status: string;
  visibility: string;
  coverMediaId?: string | null;
  expiresAt?: string | null;
  reactionCounts?: AdminReactionCounts;
}

/** 商家端列表与分析排行统一使用的四项互动微标（含 dislike）。 */
export function AdminReactionBadges({
  counts,
  className,
}: {
  counts?: AdminReactionCounts;
  className?: string;
}) {
  const { t } = useI18n();
  if (!counts) return null;
  const entries = [
    { key: 'like' as const, label: t('common.like'), count: counts.like, Icon: ThumbsUp },
    { key: 'interested' as const, label: t('common.interested'), count: counts.interested, Icon: Heart },
    { key: 'favorite' as const, label: t('common.favorite'), count: counts.favorite, Icon: Star },
    { key: 'dislike' as const, label: t('common.dislike'), count: counts.dislike, Icon: ThumbsDown },
  ].filter((entry) => entry.count > 0);
  if (entries.length === 0) return null;
  return (
    <div
      className={cn('flex flex-wrap items-center gap-1.5', className)}
      data-testid="admin-reaction-badges"
    >
      {entries.map(({ key, label, count, Icon }) => (
        <Badge
          key={key}
          aria-label={`${label}: ${count}`}
          className={cn(
            'text-[11px] tabular-nums',
            key === 'dislike' && 'bg-destructive/10',
          )}
          data-reaction-kind={key}
          variant={key === 'dislike' ? 'destructive' : 'secondary'}
        >
          <Icon aria-hidden="true" className="size-3 shrink-0" />
          <span className="sr-only">{label}</span>
          <span>{count}</span>
        </Badge>
      ))}
    </div>
  );
}

export interface AdminMedia {
  id: string;
  originalName: string;
  processingStatus: string;
  publicationStatus?: string;
  kind?: string;
}

export interface AdminAlbumDetail extends AdminAlbum {
  description: string;
  expiresAt: string | null;
  allowComments: boolean;
  allowDownload: boolean;
  coverMediaId: string | null;
  coverMediaName?: string;
  items: Array<{
    itemType: 'media' | 'product';
    mediaId: string | null;
    productId: string | null;
    sortOrder: number;
    mediaName?: string;
    mediaKind?: string;
    mediaPublicationStatus?: string;
    productName?: string;
    productStatus?: string;
  }>;
}

export interface AdminShareLink {
  id: string;
  createdAt: string;
  expiresAt: string;
  redeemedAt: string | null;
  revokedAt: string | null;
  passwordProtected: boolean;
  pricingGroupId: string | null;
}

export interface AdminPricingGroup {
  id: string;
  name: string;
}

export interface AdminComment {
  id: string;
  targetType: 'album' | 'product' | string;
  targetId: string;
  targetTitle?: string | null;
  targetSlug?: string | null;
  displayName: string;
  body: string;
  status: string;
  createdAt: string;
}

export interface AdminLead {
  id: string;
  targetType: 'album' | 'product';
  targetId: string;
  targetTitle?: string | null;
  targetSlug?: string | null;
  name: string | null;
  contact: string;
  message: string | null;
  status: 'new' | 'contacted' | 'closed';
  note: string | null;
  createdAt: string;
}

export interface AdminOrder {
  id: string;
  status: 'submitted' | 'accepted' | 'cancelled';
  paymentStatus: 'unpaid' | 'pending' | 'paid' | 'failed';
  paymentMethod: 'stripe' | 'cash' | null;
  name: string | null;
  contact: string;
  currency: string;
  subtotalAmount: number;
  discountAmount: number;
  couponCode: string | null;
  totalAmount: number;
  createdAt: string;
}

export interface AdminCoupon {
  id: string;
  code: string;
  discountType: 'fixed' | 'percentage';
  discountValue: number;
  currency: string;
  minimumSubtotalAmount: number | null;
  startsAt: string;
  expiresAt: string;
  isActive: boolean;
}

export interface AdminOrderDetail extends AdminOrder {
  items: Array<{
    id: string;
    productName: string;
    variantName: string | null;
    itemSpecification: string | null;
    quantity: number;
    unitPriceAmount: number;
    lineTotalAmount: number;
    currency: string;
  }>;
}

/** 将规范化的公开媒体路径映射为商家端鉴权预览地址，确保未绑定商品前也能实时显示缩略图与二维码图标。 */
export function resolveAdminLogoPreviewUrl(rawUrl: string | null | undefined): string | null {
  const safe = sanitizePublicUrl(rawUrl);
  if (!safe) return null;
  const match = safe.match(/^\/media\/([A-Za-z0-9_-]+)\/(thumbnail|medium|original)$/);
  if (match?.[1] && match?.[2]) {
    return adminApiGateway.paths.mediaPreview(
      match[1],
      match[2] as 'thumbnail' | 'medium' | 'original',
    );
  }
  return safe;
}

export interface AdminRecycleBinItem {
  id: string;
  organizationId: string;
  resourceType: 'album' | 'product' | 'media' | 'lead';
  resourceId: string;
  status: 'trashed' | 'restored' | 'purged';
  deletedAt: string;
  purgeAt: string;
  deletedBy?: string | null;
  deletedByName?: string | null;
  displayName: string;
  source: string;
  sourceDetail?: string | null;
  recoverable?: boolean;
  unrecoverableReason?: string | null;
  coverMediaId?: string | null;
  details?: {
    originalStatus?: string | null;
    slug?: string | null;
    itemCount?: number | null;
    priceAmount?: number | null;
    currency?: string | null;
    kind?: string | null;
    byteSize?: number | null;
    folderName?: string | null;
    targetType?: string | null;
    targetId?: string | null;
    targetTitle?: string | null;
  };
  originalState: Record<string, unknown>;
}

/** 格式化回收站素材字节数为可读大小 */
export function formatRecycleBytes(bytes: number | null | undefined): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let idx = 0;
  let value = bytes;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return `${value >= 10 || idx === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[idx]}`;
}

export function AdminLayout() {
  return <MobileAppShell mode="admin" />;
}
