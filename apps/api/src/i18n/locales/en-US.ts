// 后端 API 英文文案词典（作为全量词条键唯一真源，编译期约束 zh-CN 完全对齐）
export const enUsApiMessages = {
  // 通用与网关错误
  'api.common.payloadTooLarge': 'Request payload exceeds allowed size',
  'api.common.invalidPayload': 'Invalid request payload',
  'api.common.invalidIdOrNumber': 'Invalid identifier or numeric parameter',
  'api.common.conflict': 'Resource already exists',
  'api.common.invalidReference': 'Referenced resource is invalid',
  'api.common.internalError': 'Internal server error',
  'api.common.requestRejected': 'Request rejected',
  'api.common.tooManyRequests': 'Too many requests',
  'api.common.invalidIdempotencyKey': 'Invalid X-Idempotency-Key header',
  'api.common.idempotencyConflict':
    'Idempotency key already used with different request payload',

  // 鉴权与权限
  'api.auth.originNotAllowed': 'Origin is not allowed',
  'api.auth.authenticationRequired': 'Authentication required',
  'api.auth.permissionDenied': 'Permission denied',
  'api.auth.organizationRequired': 'Organization context is required',
  'api.auth.approvalTargetMismatch': 'Approval target does not match action',
  'api.auth.ownerOrAdminRequired': 'Owner or admin role is required',
  'api.auth.invalidLoginRequest': 'Invalid login request',
  'api.auth.singleStoreBrowserOnly':
    'Only the browser platform is supported in the single-store Web scope',
  'api.auth.validEmailOrPhoneRequired': 'A valid email or phone is required',
  'api.auth.credentialsNotConfigured':
    'Admin credentials are not configured in environment',
  'api.auth.invalidCredentials': 'Invalid credentials',
  'api.auth.sessionInvalid': 'Session is no longer valid',
  'api.auth.passwordManagedByEnv':
    'Password is managed via Docker environment variables',
  'api.auth.organizationFrozen': 'Organization is frozen and cannot accept writes',

  // 相册
  'api.albums.invalid': 'Invalid album',
  'api.albums.notCreated': 'Album was not created',
  'api.albums.notFound': 'Album not found',
  'api.albums.invalidItems': 'Invalid album items',
  'api.albums.notRestorable': 'Album is no longer restorable',
  'api.albums.invalidItemRefs': 'Album item references are invalid',
  'api.albums.passwordNotAvailable':
    'Password-protected albums are not available in MVP',
  'api.albums.expiredCannotPublish': 'Expired albums cannot be published',

  // 商品与分类属性
  'api.products.invalidSearch': 'Invalid product search',
  'api.products.invalid': 'Invalid product',
  'api.products.invalidMediaRefs': 'Product media references are invalid',
  'api.products.skuOrSlugConflict': 'Product SKU or slug already exists',
  'api.products.notCreated': 'Product was not created',
  'api.products.notFound': 'Product not found',
  'api.products.invalidTaxonomyRefs':
    'Product category or tag references are invalid',
  'api.products.invalidBrandRef': 'Product brand reference is invalid',
  'api.products.coverNotInGallery': 'Cover media must be in the product gallery',
  'api.products.bulkPublishForbidden':
    'Only owners and admins can change product publication in bulk',
  'api.products.invalidBatch': 'Invalid product batch',
  'api.products.batchNotFound': 'One or more products were not found',
  'api.products.restoreBeforeStatusChange':
    'Restore archived products before changing their status',
  'api.products.invalidApprovalOp': 'Invalid approval operation',
  'api.products.notRestorable': 'Product is no longer restorable',
  'api.products.invalidBrand': 'Invalid brand',
  'api.products.invalidCategory': 'Invalid category',
  'api.products.invalidTag': 'Invalid tag',

  // 互动、评论、埋点与联系店铺
  'api.albums.invalidApprovalOp': 'Invalid album approval operation',
  'api.engagement.featureDisabled': '{feature} feature is disabled',
  'api.engagement.feature.comments': 'Comments',
  'api.engagement.feature.reactions': 'Reactions',
  'api.engagement.feature.analytics': 'Analytics',
  'api.engagement.feature.downloads': 'Downloads',
  'api.engagement.feature.stripePayment': 'Online payment',
  'api.engagement.feature.emailReceipt': 'Order email receipt',
  'api.engagement.targetNotFound': 'Target not found',
  'api.engagement.invalidReaction': 'Invalid reaction',
  'api.engagement.invalidInteraction': 'Invalid interaction',
  'api.engagement.invalidComment': 'Invalid comment',
  'api.engagement.invalidContactTarget': 'Invalid contact target',
  'api.engagement.contactChannelUnavailable': 'Contact channel is not configured',
  'api.engagement.invalidEvent': 'Invalid event',
  'api.engagement.invalidEventTarget': 'Invalid event target',
  'api.engagement.commentNotFound': 'Comment not found',
  'api.engagement.commentNotDeleted': 'Only deleted comments can be restored',

  // 询盘线索
  'api.leads.adminRequired': 'Only store administrators can access inquiry leads',
  'api.leads.invalidInquiry': 'Invalid inquiry',
  'api.leads.targetNotFound': 'Inquiry target not found',
  'api.leads.invalidFilter': 'Invalid lead filter',
  'api.leads.notFound': 'Lead not found',
  'api.leads.invalidUpdate': 'Invalid lead update',

  // 订单与优惠券
  'api.orders.invalidCoupon': 'Invalid coupon',
  'api.orders.couponExists': 'Coupon code already exists',
  'api.orders.couponNotFound': 'Coupon not found',
  'api.orders.invalidOrder': 'Invalid order',
  'api.orders.couponUnavailable': 'Coupon is invalid or unavailable',
  'api.orders.submissionConflicted': 'Order submission conflicted',
  'api.orders.invalidFilter': 'Invalid order filter',
  'api.orders.notFound': 'Order not found',
  'api.orders.invalidUpdate': 'Invalid order update',
  'api.orders.alreadyTerminal': 'Order is already terminal',
  'api.orders.resolvePendingPaymentBeforeCancel':
    'Resolve the pending payment before cancelling this order',
  'api.orders.productUnavailable': 'Product is unavailable',
  'api.orders.invalidTotal': 'Order total is invalid',
  'api.orders.adminRequired': 'Only store administrators can access orders',

  // 支付
  'api.payments.cashAdminRequired':
    'Only store administrators can register cash payments',
  'api.payments.unavailable': 'Online payment is unavailable',
  'api.payments.disabled': 'Online payment is disabled',
  'api.payments.cannotAcceptPayment': 'Order cannot accept payment',
  'api.payments.confirmationPending': 'Payment confirmation is still pending',
  'api.payments.sessionCreateFailed': 'Unable to create payment session',
  'api.payments.cannotMarkCashPaid':
    'Order cannot be marked as paid in cash',
  'api.payments.cannotRevokeCashPayment':
    'Only active orders paid in cash can revoke payment',
  'api.payments.webhookUnavailable': 'Payment webhook is unavailable',
  'api.payments.invalidStripeSignature': 'Invalid Stripe signature',
  'api.payments.invalidStripeEvent': 'Invalid Stripe event',
  'api.payments.invalidStripeCheckoutEvent': 'Invalid Stripe Checkout event',
  'api.payments.stripeEventMismatch':
    'Stripe event does not match an order payment',

  // 一客一价与报价
  'api.pricing.invalidGroup': 'Invalid pricing group',
  'api.pricing.groupExists': 'Pricing group already exists',
  'api.pricing.groupNotFound': 'Pricing group not found',
  'api.pricing.invalidGroupId': 'Invalid pricing group id',
  'api.pricing.invalidRule': 'Invalid pricing rule',
  'api.pricing.invalidTarget': 'Pricing target is invalid',
  'api.pricing.ruleOverlap':
    'Pricing rule overlaps an existing effective period',
  'api.pricing.ruleNotFound': 'Pricing rule not found',
  'api.pricing.invalidPreview': 'Invalid pricing preview',
  'api.pricing.quoteUnavailable': 'Quote is unavailable',
  'api.pricing.minOrderNotMet': 'Minimum order quantity is not met',
  'api.pricing.variantUnavailable': 'Product or variant is unavailable',
  'api.pricing.noConfiguredPrice': 'Product has no configured price',
  'api.pricing.totalOutOfRange':
    'Quoted total is outside the supported amount range',

  // 媒资库、分片上传、以图搜图与目录标签
  'api.media.notFound': 'Media not found',
  'api.media.downloadDisabled': 'Media download is not enabled',
  'api.media.variantNotFound': 'Media variant not found',
  'api.media.mimeMismatch':
    'Only JPEG, PNG, WebP and MP4 files with matching MIME are accepted',
  'api.media.uploadRejected': 'Upload rejected',
  'api.media.fileSizeLimit':
    'Upload exceeds the configured file size limit ({maxUploadBytes} bytes)',
  'api.media.fileCountLimit': 'Upload exceeds the configured file count limit',
  'api.media.imageRequired': 'At least one image is required',
  'api.media.invalidPreflight': 'Invalid preflight payload',
  'api.media.invalidFilter': 'Invalid media library filter',
  'api.media.invalidIdFilter': 'Invalid media identifier filter',
  'api.media.invalidExportRequest': 'Invalid media export request',
  'api.media.duplicateMediaIds': 'Duplicate media identifiers are not allowed',
  'api.media.selectedUnavailable': 'Selected media is unavailable',
  'api.media.exportSizeLimit':
    'Media export exceeds the configured total size limit',
  'api.media.exportCreateFailed': 'Unable to create media export',
  'api.media.videoQueueUnavailable': 'Video processing queue is unavailable',
  'api.media.invalidId': 'Invalid media identifier',
  'api.media.failedVideoNotFound': 'Failed video not found',
  'api.media.videoRetryFailed': 'Video could not be queued for retry',
  'api.media.invalidSimilarityRequest': 'Invalid similarity search request',
  'api.media.sourceImageNotFound': 'Source image not found',
  'api.media.invalidPreviewRequest': 'Invalid media preview request',
  'api.media.previewNotFound': 'Media preview not found',
  'api.media.invalidApprovalOp': 'Invalid approval operation',
  'api.media.idRequired': 'Media id is required',
  'api.media.uploadInProgress': 'Media upload is still in progress',
  'api.media.stillReferenced': 'Media is still referenced',
  'api.media.stateChangedRetryDelete': 'Media state changed; retry the delete',
  'api.media.searchChooseImage': 'Choose one reference image.',
  'api.media.searchImageTooLarge': 'The reference image must be 5 MiB or smaller.',
  'api.media.searchImageType': 'Use a JPEG, PNG, or WebP image.',
  'api.media.searchImageFormatMismatch':
    'The image format does not match its content.',
  'api.media.searchImageDecodeFailed':
    'The reference image could not be decoded.',
  'api.media.invalidSignature':
    'File signature does not match the declared media type',
  'api.media.disallowedMarkup':
    'Disallowed script or markup signature detected in media',
  'api.media.invalidMp4Brand': 'Invalid MP4 container brand',
  'api.media.inRecycleBin': 'Media with this checksum is in the recycle bin',
  'api.media.uploadAlreadyInProgress': 'Media upload is already in progress',
  'api.media.sessionConflict':
    'Media upload session conflicts with an existing media',
  'api.media.uploadKeyInvalid': 'Upload key does not identify a media object',
  'api.media.finalizationOwnerRequired':
    'Upload finalization owner is required',
  'api.media.finalizationLeaseLost': 'Upload finalization lease was lost',
  'api.media.fileTypeNotAllowed': 'Upload file type is not allowed',
  'api.media.byteCountMismatch': 'Upload byte count mismatch',
  'api.media.checksumMismatch': 'Upload checksum mismatch',
  'api.media.imageExtMismatch':
    'Image format does not match the declared file extension',
  'api.media.storageReservationExpired': 'Storage reservation expired',

  // 分片续传与媒资目录标签
  'api.resumable.initRequired':
    'filename, totalBytes and chunkSize are required',
  'api.resumable.positiveIntegers':
    'totalBytes and chunkSize must be positive integers',
  'api.resumable.invalidSession': 'Invalid upload session',
  'api.resumable.sessionNotFound': 'Upload session not found',
  'api.resumable.chunkRequired': 'offset and chunkBase64 are required',
  'api.resumable.chunkEmpty': 'Upload chunk must not be empty',
  'api.resumable.invalidChunk': 'Invalid upload chunk',
  'api.resumable.completeFailed': 'Upload could not be completed',
  'api.resumable.uploadOrChunkLimit':
    'Upload size or chunk size exceeds the configured limit ({limit} bytes)',
  'api.resumable.chunkLimit':
    'Upload chunk exceeds the configured limit ({limit} bytes)',
  'api.storage.membershipSingleFileLimit':
    'Upload exceeds the membership single-file limit',
  'api.storage.membershipStorageQuota':
    'Upload exceeds the membership storage quota',
  'api.mediaTaxonomy.invalidFolder': 'Invalid media folder',
  'api.mediaTaxonomy.invalidTag': 'Invalid media tag',
  'api.mediaTaxonomy.invalidBatchUpdate': 'Invalid batch media update',
  'api.mediaTaxonomy.mediaNotFound': 'One or more media records were not found',
  'api.mediaTaxonomy.folderWrongStore':
    'Media folder does not belong to this store',
  'api.mediaTaxonomy.tagsWrongStore':
    'One or more media tags do not belong to this store',
  'api.mediaTaxonomy.invalidOrder': 'Invalid media order payload',
  'api.mediaTaxonomy.duplicateOrderIds': 'Duplicate media IDs in order payload',

  // 店铺设置与存储生命周期
  'api.settings.invalid': 'Invalid settings: {fields}',
  'api.settings.ownerOnlyCaps':
    'Only organization owners can adjust retention or upload caps',
  'api.settings.exceedsHostLimits':
    'Upload settings cannot exceed host server limits',
  'api.settings.invalidPublicQuery': 'Invalid public settings query',
  'api.settings.posterTranslateEmpty': 'Please enter source copy before translating',
  'api.settings.translationUnavailable': 'Translation service is not configured',
  'api.settings.translationFailed': 'Translation generation failed, please retry',
  'api.storage.invalidEntitlement': 'Invalid entitlement request',
  'api.storage.quotaManagedExternally':
    'Platform storage quotas cannot be modified through storefront settings',
  'api.storage.entitlementNotFound': 'Organization entitlement not found',
  'api.storage.invalidRecycleId': 'Recycle-bin id is invalid',
  'api.storage.recycleNotFound': 'Recycle-bin item not found',
  'api.storage.recycleNotRestorable': 'Recycle-bin item is no longer restorable',
  'api.storage.recycleCannotPurgeYet': 'Recycle-bin item cannot be purged yet',
  'api.storage.ownerReactivateOnly':
    'Only organization owners can reactivate',

  // 批量运营与价格批次
  'api.storeOps.invalidProductCopy': 'Invalid product copy',
  'api.storeOps.productCopyFailed': 'Product copy failed',
  'api.storeOps.invalidPriceAdjustment': 'Invalid price adjustment',
  'api.storeOps.pricePreviewFailed': 'Price preview failed',
  'api.storeOps.priceBatchNotFound': 'Price batch not found',
  'api.storeOps.priceBatchClosed': 'Price batch is already rolled back',
  'api.storeOps.priceBatchNotApplied': 'Price batch is not in applied state',
  'api.storeOps.priceChanged': 'Product prices changed before batch execution',
  'api.storeOps.priceChangeFailed': 'Price change failed',
  'api.storeOps.priceRollbackFailed': 'Price rollback failed',
  'api.storeOps.priceChangeBatchNotFound': 'Price change batch not found',
  'api.storeOps.invalidMediaAutoLink': 'Invalid media auto-link request',
  'api.storeOps.catalogSyncNotConfigured': 'Catalog sync is not configured',
  'api.storeOps.invalidCatalogSync': 'Invalid catalog sync request',
  'api.storeOps.catalogSyncTargetsNotFound':
    'One or more products or albums were not found',
  'api.storeOps.catalogSyncIdempotencyNotFound':
    'Catalog sync idempotency record was not found',
  'api.storeOps.catalogSyncQueueFailed': 'Catalog sync could not be queued',
  'api.storeOps.catalogSyncJobNotFound': 'Catalog sync job not found',

  // 目录导入
  'api.imports.failed': 'Import failed',
  'api.imports.allowedFormats':
    'Only .xlsx, .xls, and .csv files are allowed',
  'api.imports.fileTooLarge': 'Spreadsheet exceeds 5 MiB limit',
  'api.imports.fileRequired': 'Spreadsheet file is required',
  'api.imports.invalidSpreadsheet': 'Invalid spreadsheet',
  'api.imports.invalidImport': 'Invalid catalog import',
  'api.imports.notFound': 'Catalog import not found',
  'api.imports.invalidId': 'Invalid catalog import id',
  'api.imports.tooManySheets': 'Spreadsheet contains too many worksheets',
  'api.imports.noSheets': 'Spreadsheet has no worksheets',
  'api.imports.noHeaderRow': 'Spreadsheet has no header row',
  'api.imports.tooManyRows': 'Spreadsheet exceeds 5000 rows',
  'api.imports.invalidMoq':
    'Minimum order quantity must be a positive integer',
  'api.imports.nameAndSkuRequired': 'Name and SKU are required',
  'api.imports.currency3Letter': 'Currency must be a 3-letter code',
  'api.imports.invalidAvailability': 'Invalid availability',
  'api.imports.productNotCreated': 'Product was not created',

  // 推送与上新聚合批次
  'api.notifications.invalidPreferences': 'Invalid push preference payload',
  'api.notifications.unavailable': 'Push notifications are unavailable',
  'api.notifications.invalidSubscription': 'Invalid push subscription',
  'api.notifications.endpointBoundElsewhere':
    'Push endpoint is already bound to another visitor',
  'api.notifications.invalidEndpoint': 'Invalid push endpoint',
  'api.notifications.newProductTapBody': 'Tap to view new arrival',
  'api.arrivals.campaignNotFound': 'Campaign not found',
  'api.arrivals.invalidCampaignUpdate': 'Invalid campaign update payload',
  'api.arrivals.notPendingWindow':
    'Campaign is not in pending window state',
  'api.arrivals.notWaitingToSend': 'Campaign is not waiting to send',
  'api.arrivals.cannotCancel':
    'Campaign cannot be cancelled in its current state',
  'api.arrivals.pushNotConfigured': 'Web Push is not configured on the server',
  'api.arrivals.invalidPreviewSubscription':
    'Invalid push subscription for test preview',
  'api.arrivals.digestTitle': '{storeName}: {count} New Arrivals',
  'api.arrivals.singleBody': 'Just dropped — tap to inspect details and pricing',
  'api.arrivals.digestBody': '{sampleNames} and more are live now',
  'api.arrivals.previewTitle': 'New Arrival Preview Test',
  'api.arrivals.previewBody':
    'Web Push channel is active and ready for aggregated arrivals.',
  'api.arrivals.previewSubscriptionExpired':
    'Browser push subscription expired; re-grant permission first',
  'api.arrivals.previewDeliveryFailed':
    'Failed to deliver test Web Push notification',

  // 隐私、私密分享、短链、任务与社交域
  'api.privacy.invalidConsent': 'Invalid privacy consent',
  'api.privacy.merchantDeletionDisabled':
    'Single-store merchant account deletion is disabled',
  'api.shares.invalidLink': 'Invalid share link',
  'api.shortLinks.invalidTarget': 'Invalid short link target',
  'api.shortLinks.notFound': 'Short link not found',
  'api.tasks.createRequired': 'kind, payload and idempotencyKey are required',
  'api.tasks.internalReserved':
    'This task is reserved for internal lifecycle operations',
  'api.tasks.domainApiOnly':
    'This task must be created through its domain API',
  'api.tasks.invalid': 'Invalid task',
  'api.tasks.notFound': 'Task not found',
  'api.tasks.workerIdRequired': 'workerId is required',
  'api.tasks.workerLeaseRequired': 'workerId and leaseToken are required',
  'api.tasks.cannotComplete': 'Task cannot be completed',
  'api.tasks.failRequired': 'workerId, leaseToken and error are required',
  'api.tasks.cannotFail': 'Task cannot be failed',
  'api.tasks.cannotCancel': 'Task cannot be cancelled',
  'api.tasks.cannotReplay': 'Task cannot be replayed',
  'api.social.invalidPayload': 'Invalid payload',
  'api.social.invalidAlbumPayload': 'Invalid album payload',
} as const;

export type ApiMessageKey = keyof typeof enUsApiMessages;
