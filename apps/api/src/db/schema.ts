import { sql } from 'drizzle-orm';
import type { LocalizedTextValue } from '@album-commerce/contracts';
import {
  bigint,
  bigserial,
  boolean,
  char,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

export const albumStatusEnum = pgEnum('album_status', [
  'draft',
  'published',
  'archived',
]);
export const albumVisibilityEnum = pgEnum('album_visibility', [
  'public',
  'private',
]);
export const productStatusEnum = pgEnum('product_status', [
  'draft',
  'published',
  'archived',
]);
export const availabilityEnum = pgEnum('product_availability', [
  'available',
  'limited',
  'out_of_stock',
  'contact_for_price',
]);
export const processingStatusEnum = pgEnum('media_processing_status', [
  'pending',
  'ready',
  'failed',
]);
export const mediaKindEnum = pgEnum('media_kind', ['image', 'video']);
export const mediaPublicationStatusEnum = pgEnum('media_publication_status', [
  'draft',
  'published',
  'archived',
]);
export const taxonomyTypeEnum = pgEnum('taxonomy_type', [
  'brand',
  'category',
  'tag',
  'media_tag',
  'media_folder',
  'pricing_group',
]);
export const taxonomyEntityTypeEnum = pgEnum('taxonomy_entity_type', [
  'product',
  'media',
]);
export const batchJobTypeEnum = pgEnum('batch_job_type', [
  'catalog_import',
  'price_change',
  'catalog_sync',
]);
export const batchJobStatusEnum = pgEnum('batch_job_status', [
  'preview',
  'applied',
  'rolled_back',
  'processing',
  'queued',
  'running',
  'completed',
  'failed',
]);
export const newArrivalCampaignStatusEnum = pgEnum(
  'new_arrival_campaign_status',
  ['pending_window', 'sending', 'completed', 'cancelled', 'skipped'],
);
export const albumItemTypeEnum = pgEnum('album_item_type', [
  'media',
  'product',
]);
export const productMediaRoleEnum = pgEnum('product_media_role', [
  'cover',
  'gallery',
]);
export const targetTypeEnum = pgEnum('target_type', ['album', 'product']);
export const reactionTypeEnum = pgEnum('reaction_type', [
  'like',
  'dislike',
  'interested',
  'favorite',
]);
export const commentStatusEnum = pgEnum('comment_status', [
  'pending',
  'approved',
  'hidden',
  'deleted',
]);
export const leadStatusEnum = pgEnum('lead_status', [
  'new',
  'contacted',
  'closed',
]);
export const orderStatusEnum = pgEnum('order_status', [
  'submitted',
  'accepted',
  'cancelled',
]);
export const orderPaymentStatusEnum = pgEnum('order_payment_status', [
  'unpaid',
  'pending',
  'paid',
  'failed',
]);
export const orderPaymentMethodEnum = pgEnum('order_payment_method', [
  'stripe',
  'cash',
]);
export const couponDiscountTypeEnum = pgEnum('coupon_discount_type', [
  'fixed',
  'percentage',
]);
export const devicePlatformEnum = pgEnum('device_platform', [
  'browser',
  'unknown',
]);
export const recycleBinStatusEnum = pgEnum('recycle_bin_status', [
  'trashed',
  'restored',
  'purged',
]);
export const recycleResourceTypeEnum = pgEnum('recycle_resource_type', [
  'media',
  'album',
  'product',
  'lead',
]);
export const taskKindEnum = pgEnum('task_kind', [
  'upload',
  'transcode',
  'translation',
  'report',
]);
export const taskStatusEnum = pgEnum('task_status', [
  'queued',
  'running',
  'retry',
  'cancelled',
  'succeeded',
  'failed',
]);
export const pushDeliveryStatusEnum = pgEnum('push_delivery_status', [
  'queued',
  'sent',
  'failed',
]);
export const resumableUploadStatusEnum = pgEnum('resumable_upload_status', [
  'active',
  'finalizing',
  'completed',
  'aborted',
]);

export const taskQueueTasks = pgTable(
  'task_queue_tasks',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: text('organization_id').notNull(),
    kind: taskKindEnum('kind').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    status: taskStatusEnum('status').notNull().default('queued'),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(3),
    availableAt: timestamp('available_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    workerId: text('worker_id'),
    leaseToken: text('lease_token'),
    leaseUntil: timestamp('lease_until', { withTimezone: true }),
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex('task_queue_org_idempotency_idx').on(
      table.organizationId,
      table.idempotencyKey,
    ),
    index('task_queue_claim_idx').on(
      table.status,
      table.availableAt,
      table.createdAt,
    ),
    index('task_queue_lease_idx').on(table.status, table.leaseUntil),
  ],
);

export const resumableUploadSessions = pgTable(
  'resumable_upload_sessions',
  {
    id: uuid('id').primaryKey(),
    organizationId: text('organization_id').notNull(),
    ownerId: text('owner_id').notNull(),
    metadata: jsonb('metadata')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    status: resumableUploadStatusEnum('status').notNull().default('active'),
    reservationId: text('reservation_id'),
    finalizationOwner: text('finalization_owner'),
    finalizationLeaseUntil: timestamp('finalization_lease_until', {
      withTimezone: true,
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('resumable_upload_status_lease_idx').on(
      table.status,
      table.finalizationLeaseUntil,
    ),
    index('resumable_upload_organization_idx').on(table.organizationId),
  ],
);

export const organizations = pgTable('organizations', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: text('name').notNull(),
  storageQuotaBytes: bigint('storage_quota_bytes', { mode: 'number' })
    .notNull()
    .default(5 * 1024 * 1024 * 1024),
  singleFileMaxBytes: bigint('single_file_max_bytes', { mode: 'number' })
    .notNull()
    .default(128 * 1024 * 1024),
  maxVideoBytes: bigint('max_video_bytes', { mode: 'number' })
    .notNull()
    .default(500 * 1024 * 1024),
  recycleRetentionDays: integer('recycle_retention_days').notNull().default(30),
  usedBytes: bigint('used_bytes', { mode: 'number' }).notNull().default(0),
  reservedBytes: bigint('reserved_bytes', { mode: 'number' })
    .notNull()
    .default(0),
  mediaCount: integer('media_count').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tokenHash: text('token_hash').notNull().unique(),
    adminUserId: uuid('admin_user_id').notNull(),
    organizationId: uuid('organization_id').references(() => organizations.id, {
      onDelete: 'set null',
    }),
    deviceName: text('device_name').notNull().default('Browser'),
    platform: devicePlatformEnum('platform').notNull().default('browser'),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    userAgentHint: text('user_agent_hint'),
  },
  (table) => [
    index('sessions_admin_user_id_idx').on(table.adminUserId),
    index('sessions_organization_id_idx').on(table.organizationId),
  ],
);

export const media = pgTable(
  'media',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    folderId: uuid('folder_id').references(() => taxonomies.id, {
      onDelete: 'set null',
    }),
    storageKey: text('storage_key').notNull().unique(),
    originalName: text('original_name').notNull(),
    copyText: text('copy_text'),
    mimeType: text('mime_type').notNull(),
    kind: mediaKindEnum('kind').notNull().default('image'),
    publicationStatus: mediaPublicationStatusEnum('publication_status')
      .notNull()
      .default('published'),
    sortOrder: integer('sort_order').notNull().default(0),
    byteSize: bigint('byte_size', { mode: 'number' }).notNull(),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    sha256: text('sha256').notNull(),
    perceptualHash: text('perceptual_hash'),
    processingError: text('processing_error'),
    processingStatus: processingStatusEnum('processing_status')
      .notNull()
      .default('pending'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('media_sha256_idx').on(table.organizationId, table.sha256),
    index('media_perceptual_hash_idx').on(
      table.organizationId,
      table.perceptualHash,
    ),
    index('media_organization_idx').on(table.organizationId),
    index('media_folder_idx').on(table.organizationId, table.folderId),
    index('media_publication_sort_idx').on(
      table.organizationId,
      table.publicationStatus,
      table.sortOrder,
    ),
  ],
);

export const recycleBinItems = pgTable(
  'recycle_bin_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    resourceType: recycleResourceTypeEnum('resource_type').notNull(),
    resourceId: uuid('resource_id').notNull(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }).notNull(),
    purgeAt: timestamp('purge_at', { withTimezone: true }).notNull(),
    deletedBy: uuid('deleted_by'),
    originalState: jsonb('original_state')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    status: recycleBinStatusEnum('status').notNull().default('trashed'),
    restoredAt: timestamp('restored_at', { withTimezone: true }),
    purgedAt: timestamp('purged_at', { withTimezone: true }),
    storagePrefix: text('storage_prefix'),
    cleanupPending: boolean('cleanup_pending').notNull().default(false),
    cleanupError: text('cleanup_error'),
    version: integer('version').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex('recycle_bin_resource_idx').on(
      table.organizationId,
      table.resourceType,
      table.resourceId,
    ),
    index('recycle_bin_purge_idx').on(
      table.organizationId,
      table.status,
      table.purgeAt,
    ),
  ],
);

export const albums = pgTable(
  'albums',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    slug: text('slug').notNull().unique(),
    description: text('description').notNull().default(''),
    status: albumStatusEnum('status').notNull().default('draft'),
    visibility: albumVisibilityEnum('visibility').notNull().default('private'),
    coverMediaId: uuid('cover_media_id').references(() => media.id, {
      onDelete: 'set null',
    }),
    allowComments: boolean('allow_comments').notNull().default(true),
    allowDownload: boolean('allow_download').notNull().default(false),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [
    index('albums_organization_idx').on(table.organizationId),
    index('albums_public_feed_idx').on(
      table.organizationId,
      table.status,
      table.visibility,
      table.updatedAt,
    ),
  ],
);

// 统一字典表：收口品牌、类目、商品标签、媒体标签与客户定价组
export const taxonomies = pgTable(
  'taxonomies',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    type: taxonomyTypeEnum('type').notNull(),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex('taxonomies_org_type_slug_uidx').on(
      table.organizationId,
      table.type,
      table.slug,
    ),
    uniqueIndex('taxonomies_org_type_name_uidx').on(
      table.organizationId,
      table.type,
      table.name,
    ),
    index('taxonomies_org_type_idx').on(table.organizationId, table.type),
  ],
);

export const entityTaxonomies = pgTable(
  'entity_taxonomies',
  {
    entityType: taxonomyEntityTypeEnum('entity_type').notNull(),
    entityId: uuid('entity_id').notNull(),
    taxonomyId: uuid('taxonomy_id')
      .notNull()
      .references(() => taxonomies.id, { onDelete: 'cascade' }),
  },
  (table) => [
    primaryKey({
      columns: [table.entityType, table.entityId, table.taxonomyId],
    }),
    index('entity_taxonomies_taxonomy_idx').on(
      table.entityType,
      table.taxonomyId,
      table.entityId,
    ),
  ],
);

export const albumShareLinks = pgTable(
  'album_share_links',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    albumId: uuid('album_id')
      .notNull()
      .references(() => albums.id, { onDelete: 'cascade' }),
    pricingGroupId: uuid('pricing_group_id').references(() => taxonomies.id, {
      onDelete: 'set null',
    }),
    tokenHash: text('token_hash').notNull().unique(),
    passwordHash: text('password_hash'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdBy: uuid('created_by'),
    redeemedAt: timestamp('redeemed_at', { withTimezone: true }),
    accessSessionHash: text('access_session_hash').unique(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('album_share_links_album_idx').on(
      table.organizationId,
      table.albumId,
    ),
    index('album_share_links_expiry_idx').on(table.expiresAt),
  ],
);

// 商品 SPU 主表：价格、货号、SKU 等规格属性统一下沉至 product_variants
export const products = pgTable(
  'products',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    slug: text('slug').notNull().unique(),
    summary: text('summary'),
    description: text('description').notNull().default(''),
    brandId: uuid('brand_id').references(() => taxonomies.id, {
      onDelete: 'set null',
    }),
    status: productStatusEnum('status').notNull().default('draft'),
    firstPublishedAt: timestamp('first_published_at', { withTimezone: true }),
    publicFirstPublishedAt: timestamp('public_first_published_at', {
      withTimezone: true,
    }),
    coverMediaId: uuid('cover_media_id').references(() => media.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [
    index('products_organization_idx').on(table.organizationId),
    index('products_public_search_idx').on(
      table.organizationId,
      table.status,
      table.deletedAt,
      table.createdAt,
    ),
    index('products_public_arrivals_idx')
      .on(table.organizationId, table.publicFirstPublishedAt)
      .where(sql`${table.deletedAt} IS NULL AND ${table.status} = 'published'`),
  ],
);

export const productVariants = pgTable(
  'product_variants',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    sku: text('sku').notNull(),
    itemNumber: text('item_number'),
    specification: text('specification'),
    priceAmount: bigint('price_amount', { mode: 'number' }),
    currency: char('currency', { length: 3 }).notNull(),
    availability: availabilityEnum('availability')
      .notNull()
      .default('available'),
    minOrderQuantity: integer('min_order_quantity').notNull().default(1),
    mixBatchRule: text('mix_batch_rule'),
    isDefault: boolean('is_default').notNull().default(false),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex('product_variants_product_sku_uidx').on(
      table.productId,
      table.sku,
    ),
    index('product_variants_product_sort_idx').on(
      table.productId,
      table.sortOrder,
    ),
    index('product_variants_item_number_idx').on(table.itemNumber),
  ],
);

export const productPriceRules = pgTable(
  'product_price_rules',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    pricingGroupId: uuid('pricing_group_id')
      .notNull()
      .references(() => taxonomies.id, { onDelete: 'cascade' }),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    variantId: uuid('variant_id').references(() => productVariants.id, {
      onDelete: 'cascade',
    }),
    minQuantity: integer('min_quantity').notNull(),
    priceAmount: bigint('price_amount', { mode: 'number' }).notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    validFrom: timestamp('valid_from', { withTimezone: true }).notNull(),
    validUntil: timestamp('valid_until', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    check(
      'product_price_rules_min_quantity_check',
      sql`${table.minQuantity} > 0`,
    ),
    check(
      'product_price_rules_price_amount_check',
      sql`${table.priceAmount} >= 0`,
    ),
    check(
      'product_price_rules_valid_range_check',
      sql`${table.validUntil} IS NULL OR ${table.validUntil} > ${table.validFrom}`,
    ),
    index('product_price_rules_lookup_idx').on(
      table.organizationId,
      table.pricingGroupId,
      table.productId,
      table.variantId,
      table.minQuantity,
    ),
  ],
);

// 统一批处理作业表：收口目录导入、批量调价与相册同步作业
export const batchJobs = pgTable(
  'batch_jobs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    jobType: batchJobTypeEnum('job_type').notNull(),
    status: batchJobStatusEnum('status').notNull().default('preview'),
    idempotencyKey: text('idempotency_key').notNull(),
    taskId: uuid('task_id'),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    result: jsonb('result').$type<Record<string, unknown>>().notNull().default({}),
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex('batch_jobs_org_type_idempotency_uidx').on(
      table.organizationId,
      table.jobType,
      table.idempotencyKey,
    ),
    index('batch_jobs_org_type_created_idx').on(
      table.organizationId,
      table.jobType,
      table.createdAt,
    ),
  ],
);

export const albumItems = pgTable(
  'album_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    albumId: uuid('album_id')
      .notNull()
      .references(() => albums.id, { onDelete: 'cascade' }),
    itemType: albumItemTypeEnum('item_type').notNull(),
    mediaId: uuid('media_id').references(() => media.id, {
      onDelete: 'cascade',
    }),
    productId: uuid('product_id').references(() => products.id, {
      onDelete: 'cascade',
    }),
    caption: text('caption'),
    sortOrder: integer('sort_order').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('album_items_album_sort_idx').on(table.albumId, table.sortOrder),
    index('album_items_product_idx').on(table.productId, table.albumId),
    check(
      'album_items_type_reference_check',
      sql`(${table.itemType} = 'media' AND ${table.mediaId} IS NOT NULL AND ${table.productId} IS NULL) OR (${table.itemType} = 'product' AND ${table.mediaId} IS NULL AND ${table.productId} IS NOT NULL)`,
    ),
  ],
);

export const productMedia = pgTable(
  'product_media',
  {
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    mediaId: uuid('media_id')
      .notNull()
      .references(() => media.id, { onDelete: 'cascade' }),
    sortOrder: integer('sort_order').notNull(),
    role: productMediaRoleEnum('role').notNull().default('gallery'),
  },
  (table) => [primaryKey({ columns: [table.productId, table.mediaId] })],
);

export const visitors = pgTable('visitors', {
  id: uuid('id').defaultRandom().primaryKey(),
  visitorKeyHash: text('visitor_key_hash').notNull().unique(),
  newArrivalAlerts: boolean('new_arrival_alerts').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const pushSubscriptions = pgTable(
  'push_subscriptions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    visitorId: uuid('visitor_id')
      .notNull()
      .references(() => visitors.id, { onDelete: 'cascade' }),
    endpointHash: text('endpoint_hash').notNull().unique(),
    endpointCiphertext: text('endpoint_ciphertext').notNull(),
    keysCiphertext: text('keys_ciphertext').notNull(),
    locale: text('locale').notNull().default('zh-CN'),
    active: boolean('active').notNull().default(true),
    lastDeliveredAt: timestamp('last_delivered_at', { withTimezone: true }),
    failureCount: integer('failure_count').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('push_subscriptions_visitor_idx').on(table.visitorId, table.active),
  ],
);

export const newArrivalCampaigns = pgTable(
  'new_arrival_campaigns',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    status: newArrivalCampaignStatusEnum('status')
      .notNull()
      .default('pending_window'),
    triggerSource: text('trigger_source').notNull().default('product_publish'),
    customTitle: jsonb('custom_title').$type<LocalizedTextValue | null>(),
    customBody: jsonb('custom_body').$type<LocalizedTextValue | null>(),
    windowEndsAt: timestamp('window_ends_at', { withTimezone: true }).notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    targetAudienceCount: integer('target_audience_count').notNull().default(0),
    sentCount: integer('sent_count').notNull().default(0),
    failedCount: integer('failed_count').notNull().default(0),
    skippedCapCount: integer('skipped_cap_count').notNull().default(0),
    clickCount: integer('click_count').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('new_arrival_campaigns_org_status_idx').on(
      table.organizationId,
      table.status,
      table.windowEndsAt,
    ),
    index('new_arrival_campaigns_org_created_idx').on(
      table.organizationId,
      table.createdAt,
    ),
  ],
);

export const newArrivalCampaignItems = pgTable(
  'new_arrival_campaign_items',
  {
    campaignId: uuid('campaign_id')
      .notNull()
      .references(() => newArrivalCampaigns.id, { onDelete: 'cascade' }),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.campaignId, table.productId] }),
    index('new_arrival_campaign_items_product_idx').on(table.productId),
  ],
);

export const pushDeliveries = pgTable(
  'push_deliveries',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    campaignId: uuid('campaign_id').references(() => newArrivalCampaigns.id, {
      onDelete: 'cascade',
    }),
    subscriptionId: uuid('subscription_id')
      .notNull()
      .references(() => pushSubscriptions.id, { onDelete: 'cascade' }),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    status: pushDeliveryStatusEnum('status').notNull().default('queued'),
    attempts: integer('attempts').notNull().default(0),
    errorCode: text('error_code'),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex('push_deliveries_subscription_product_idx').on(
      table.subscriptionId,
      table.productId,
    ),
    uniqueIndex('push_deliveries_campaign_subscription_uidx')
      .on(table.campaignId, table.subscriptionId)
      .where(sql`${table.campaignId} IS NOT NULL`),
    index('push_deliveries_subscription_sent_idx').on(
      table.subscriptionId,
      table.status,
      table.sentAt,
    ),
    index('push_deliveries_product_status_idx').on(
      table.productId,
      table.status,
    ),
  ],
);

export const reactions = pgTable(
  'reactions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    visitorId: uuid('visitor_id')
      .notNull()
      .references(() => visitors.id, { onDelete: 'cascade' }),
    targetType: targetTypeEnum('target_type').notNull(),
    targetId: uuid('target_id').notNull(),
    reactionType: reactionTypeEnum('reaction_type').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex('reactions_visitor_target_type_idx').on(
      table.visitorId,
      table.targetType,
      table.targetId,
      table.reactionType,
    ),
    uniqueIndex('reactions_visitor_target_state_idx')
      .on(table.visitorId, table.targetType, table.targetId)
      .where(sql`${table.reactionType} in ('like', 'dislike')`),
    index('reactions_target_reaction_idx').on(
      table.targetType,
      table.targetId,
      table.reactionType,
    ),
    index('reactions_updated_created_id_idx').on(
      table.updatedAt,
      table.createdAt,
      table.id,
    ),
  ],
);

export const comments = pgTable(
  'comments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    targetType: targetTypeEnum('target_type').notNull(),
    targetId: uuid('target_id').notNull(),
    visitorId: uuid('visitor_id').references(() => visitors.id, {
      onDelete: 'set null',
    }),
    displayName: text('display_name').notNull(),
    body: text('body').notNull(),
    status: commentStatusEnum('status').notNull().default('pending'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('comments_target_status_created_idx').on(
      table.targetType,
      table.targetId,
      table.status,
      table.createdAt,
    ),
    index('comments_org_status_created_idx').on(
      table.organizationId,
      table.status,
      table.createdAt,
    ),
  ],
);

export const leads = pgTable(
  'leads',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    targetType: targetTypeEnum('target_type').notNull(),
    targetId: uuid('target_id').notNull(),
    name: text('name'),
    contact: text('contact').notNull(),
    message: text('message'),
    consentAt: timestamp('consent_at', { withTimezone: true }).notNull(),
    status: leadStatusEnum('status').notNull().default('new'),
    note: text('note'),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('leads_organization_status_created_idx').on(
      table.organizationId,
      table.status,
      table.createdAt,
    ),
  ],
);

export const orders = pgTable(
  'orders',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    albumId: uuid('album_id').references(() => albums.id, {
      onDelete: 'set null',
    }),
    status: orderStatusEnum('status').notNull().default('submitted'),
    paymentStatus: orderPaymentStatusEnum('payment_status')
      .notNull()
      .default('unpaid'),
    paymentMethod: orderPaymentMethodEnum('payment_method'),
    stripeSessionId: text('stripe_session_id').unique(),
    stripeSessionUrl: text('stripe_session_url'),
    stripeSessionExpiresAt: timestamp('stripe_session_expires_at', {
      withTimezone: true,
    }),
    paymentAttempt: integer('payment_attempt').notNull().default(0),
    idempotencyKey: text('idempotency_key').notNull(),
    name: text('name'),
    contact: text('contact').notNull(),
    consentAt: timestamp('consent_at', { withTimezone: true }).notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    subtotalAmount: bigint('subtotal_amount', { mode: 'number' })
      .notNull()
      .default(0),
    discountAmount: bigint('discount_amount', { mode: 'number' })
      .notNull()
      .default(0),
    couponCode: text('coupon_code'),
    totalAmount: bigint('total_amount', { mode: 'number' }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex('orders_organization_idempotency_uidx').on(
      table.organizationId,
      table.idempotencyKey,
    ),
    index('orders_organization_status_created_idx').on(
      table.organizationId,
      table.status,
      table.createdAt,
    ),
    check(
      'orders_idempotency_key_length_check',
      sql`char_length(${table.idempotencyKey}) BETWEEN 16 AND 128`,
    ),
    check('orders_total_amount_check', sql`${table.totalAmount} >= 0`),
    check(
      'orders_discount_snapshot_check',
      sql`${table.subtotalAmount} >= 0 AND ${table.discountAmount} >= 0 AND ${table.discountAmount} <= ${table.subtotalAmount} AND ${table.totalAmount} = ${table.subtotalAmount} - ${table.discountAmount}`,
    ),
  ],
);

export const orderItems = pgTable(
  'order_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    productId: uuid('product_id').references(() => products.id, {
      onDelete: 'set null',
    }),
    variantId: uuid('variant_id').references(() => productVariants.id, {
      onDelete: 'set null',
    }),
    productName: text('product_name').notNull(),
    variantName: text('variant_name'),
    itemSpecification: text('item_specification'),
    quantity: integer('quantity').notNull(),
    unitPriceAmount: bigint('unit_price_amount', { mode: 'number' }).notNull(),
    lineTotalAmount: bigint('line_total_amount', { mode: 'number' }).notNull(),
    currency: char('currency', { length: 3 }).notNull(),
  },
  (table) => [
    index('order_items_order_idx').on(table.orderId),
    check('order_items_quantity_check', sql`${table.quantity} > 0`),
    check('order_items_unit_price_check', sql`${table.unitPriceAmount} >= 0`),
    check('order_items_line_total_check', sql`${table.lineTotalAmount} >= 0`),
  ],
);

export const coupons = pgTable(
  'coupons',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    code: text('code').notNull(),
    discountType: couponDiscountTypeEnum('discount_type').notNull(),
    discountValue: bigint('discount_value', { mode: 'number' }).notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    minimumSubtotalAmount: bigint('minimum_subtotal_amount', {
      mode: 'number',
    }),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex('coupons_organization_code_uidx').on(
      table.organizationId,
      table.code,
    ),
    index('coupons_org_created_idx').on(table.organizationId, table.createdAt),
    check(
      'coupons_code_format_check',
      sql`${table.code} ~ '^[A-Z0-9_-]{3,32}$'`,
    ),
    check(
      'coupons_discount_value_check',
      sql`${table.discountValue} > 0 AND (${table.discountType} = 'fixed' OR ${table.discountValue} < 10000)`,
    ),
    check(
      'coupons_minimum_subtotal_check',
      sql`${table.minimumSubtotalAmount} IS NULL OR ${table.minimumSubtotalAmount} >= 0`,
    ),
    check(
      'coupons_time_window_check',
      sql`${table.expiresAt} > ${table.startsAt}`,
    ),
  ],
);

export const stripeWebhookEvents = pgTable('stripe_webhook_events', {
  id: text('id').primaryKey(),
  orderId: uuid('order_id')
    .notNull()
    .references(() => orders.id, { onDelete: 'cascade' }),
  eventType: text('event_type').notNull(),
  processedAt: timestamp('processed_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const analyticsEvents = pgTable(
  'analytics_events',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    eventType: text('event_type').notNull(),
    targetType: text('target_type').notNull(),
    targetId: uuid('target_id'),
    organizationId: uuid('organization_id').references(() => organizations.id, {
      onDelete: 'set null',
    }),
    visitorId: uuid('visitor_id').references(() => visitors.id, {
      onDelete: 'set null',
    }),
    channel: text('channel'),
    metadata: jsonb('metadata')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('analytics_events_created_at_idx').on(table.createdAt),
    index('analytics_events_type_target_idx').on(
      table.eventType,
      table.targetId,
    ),
    index('analytics_events_org_created_type_idx').on(
      table.organizationId,
      table.createdAt,
      table.eventType,
    ),
  ],
);

export const storeSettings = pgTable(
  'store_settings',
  {
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    value: jsonb('value').$type<unknown>().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.organizationId, table.key] }),
  ],
);

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    organizationId: uuid('organization_id').references(() => organizations.id, {
      onDelete: 'set null',
    }),
    adminUserId: uuid('admin_user_id'),
    action: text('action').notNull(),
    targetType: text('target_type').notNull(),
    targetId: uuid('target_id'),
    summary: jsonb('summary')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('audit_logs_created_at_idx').on(table.createdAt),
    index('audit_logs_org_created_idx').on(
      table.organizationId,
      table.createdAt,
    ),
  ],
);

export const shortLinks = pgTable(
  'short_links',
  {
    code: text('code').primaryKey(),
    targetType: text('target_type').notNull(),
    targetKey: text('target_key').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex('short_links_target_uidx').on(table.targetType, table.targetKey),
    check(
      'short_links_target_type_check',
      sql`${table.targetType} IN ('album', 'product', 'order')`,
    ),
  ],
);

export const socialProfiles = pgTable(
  'social_profiles',
  {
    handle: text('handle').primaryKey(),
    displayName: text('display_name').notNull(),
    socialLinks: jsonb('social_links')
      .$type<Array<{ platform: string; handleOrUrl: string }>>()
      .notNull()
      .default([]),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [index('social_profiles_created_at_idx').on(table.createdAt)],
);

export const socialSavedAlbums = pgTable(
  'social_saved_albums',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    ownerHandle: text('owner_handle')
      .notNull()
      .references(() => socialProfiles.handle, { onDelete: 'cascade' }),
    slug: text('slug').notNull(),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    coverUrl: text('cover_url'),
    savedAt: timestamp('saved_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex('social_saved_albums_owner_slug_uidx').on(
      table.ownerHandle,
      table.slug,
    ),
  ],
);

// 统一 API 幂等记录表：按业务域 + 客户端 Idempotency-Key 缓存响应并在重放时校验请求摘要
export const apiIdempotencyRecords = pgTable(
  'api_idempotency_records',
  {
    scope: text('scope').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    requestHash: text('request_hash').notNull(),
    statusCode: integer('status_code').notNull(),
    responseBody: jsonb('response_body').$type<unknown>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.scope, table.idempotencyKey] }),
    index('api_idempotency_records_expires_at_idx').on(table.expiresAt),
  ],
);

export const schema = {
  organizations,
  sessions,
  taskQueueTasks,
  batchJobs,
  resumableUploadSessions,
  shortLinks,
  socialProfiles,
  socialSavedAlbums,
  apiIdempotencyRecords,
  media,
  recycleBinItems,
  albums,
  albumShareLinks,
  albumItems,
  products,
  productVariants,
  productMedia,
  taxonomies,
  entityTaxonomies,
  productPriceRules,
  visitors,
  pushSubscriptions,
  newArrivalCampaigns,
  newArrivalCampaignItems,
  pushDeliveries,
  reactions,
  comments,
  leads,
  orders,
  orderItems,
  coupons,
  stripeWebhookEvents,
  analyticsEvents,
  storeSettings,
  auditLogs,
};
